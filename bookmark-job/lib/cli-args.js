'use strict';

const USAGE = `Usage:
  gistify-job [options]
  gistify-job retry <url> [--config <path>]
  gistify-job dismiss <url> [--config <path>]
  gistify-job install-schedule [--interval <hours> | --nightly <HH:MM>] [--config <path>] [--dry-run]
  gistify-job uninstall-schedule

Options (default run):
  --days <N>           Summarize bookmarks added in the last N days
  --since <YYYY-MM-DD> Start date (inclusive, local timezone)
  --until <YYYY-MM-DD> End date (inclusive, local timezone)
  --today              Shorthand for --since <today>
  --all                Ignore time cutoff and scan all bookmarks in scope
  --folder <name>      Override configured bookmarkFolder (use "" for all folders)
  --dry-run            List matching bookmarks without calling LLM or committing
  --force              Reprocess URLs even if already marked done in state.json
  --config <path>      Path to config.json (default: ~/.config/gistify-job/config.json)
  --trigger <type>     Log trigger label: manual | scheduled (default: manual)
  -h, --help           Show this help message

Options (install-schedule):
  --interval <hours>   Run every N hours (default: 4)
  --nightly <HH:MM>    Run once daily at HH:MM local time (e.g. 22:00)
  --dry-run            Print the launchd plist without writing or loading it
`;

const SUBCOMMANDS = new Set(['retry', 'dismiss', 'install-schedule', 'uninstall-schedule']);

function parseDateArg(value, flagName, endOfDay = false) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!match) {
    throw new Error(`Invalid date for ${flagName}: "${value}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);

  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    throw new Error(`Invalid calendar date for ${flagName}: "${value}".`);
  }
  return dt;
}

function formatLocalDate(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseCliArgs(argv) {
  const args = {
    command: 'run',
    targetUrl: null,
    days: null,
    since: null,
    until: null,
    today: false,
    all: false,
    dryRun: false,
    force: false,
    configPath: null,
    folder: undefined,
    trigger: 'manual',
    intervalHours: null,
    nightly: null,
    help: false
  };

  let i = 0;
  if (argv.length > 0 && SUBCOMMANDS.has(argv[0])) {
    args.command = argv[0];
    i = 1;
  }

  for (; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      args.help = true;
    } else if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--force') {
      args.force = true;
    } else if (token === '--today') {
      args.today = true;
    } else if (token === '--all') {
      args.all = true;
    } else if (token === '--days') {
      const next = argv[++i];
      const num = Number(next);
      if (!next || !Number.isFinite(num) || num <= 0) {
        throw new Error(`--days requires a positive number, got "${next || ''}".`);
      }
      args.days = num;
    } else if (token === '--since') {
      const next = argv[++i];
      if (!next) throw new Error('--since requires a YYYY-MM-DD value.');
      parseDateArg(next, '--since', false);
      args.since = next;
    } else if (token === '--until') {
      const next = argv[++i];
      if (!next) throw new Error('--until requires a YYYY-MM-DD value.');
      parseDateArg(next, '--until', true);
      args.until = next;
    } else if (token === '--config') {
      const next = argv[++i];
      if (!next) throw new Error('--config requires a file path.');
      args.configPath = next;
    } else if (token === '--folder') {
      const next = argv[++i];
      if (next === undefined) throw new Error('--folder requires a value.');
      args.folder = next;
    } else if (token === '--trigger') {
      const next = argv[++i];
      if (!next) throw new Error('--trigger requires a value.');
      args.trigger = next;
    } else if (token === '--interval') {
      const next = argv[++i];
      const num = Number(next);
      if (!next || !Number.isFinite(num) || num <= 0) {
        throw new Error(`--interval requires a positive number of hours, got "${next || ''}".`);
      }
      args.intervalHours = num;
    } else if (token === '--nightly') {
      const next = argv[++i];
      if (!next) throw new Error('--nightly requires an HH:MM value.');
      args.nightly = next;
    } else if (
      (args.command === 'retry' || args.command === 'dismiss') &&
      !token.startsWith('-') &&
      !args.targetUrl
    ) {
      args.targetUrl = token;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (args.help) {
    return args;
  }

  if ((args.command === 'retry' || args.command === 'dismiss') && !args.targetUrl) {
    throw new Error(`${args.command} requires a <url> argument.`);
  }

  if (args.command === 'install-schedule' && args.intervalHours !== null && args.nightly !== null) {
    throw new Error('Cannot combine --interval and --nightly.');
  }

  const timeModes = [
    args.days !== null,
    args.since !== null || args.until !== null,
    args.today,
    args.all
  ].filter(Boolean).length;

  if (timeModes > 1) {
    throw new Error('Cannot combine --days, --since/--until, --today, and --all.');
  }

  return args;
}

function resolveTimeWindow(cliArgs, lookbackDays = 14, now = new Date()) {
  if (cliArgs.all) {
    return { sinceMs: null, untilMs: null, label: 'all' };
  }

  if (cliArgs.today) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayStr = formatLocalDate(start);
    return {
      sinceMs: start.getTime(),
      untilMs: now.getTime(),
      label: `${todayStr}..${todayStr}`
    };
  }

  if (cliArgs.since !== null || cliArgs.until !== null) {
    const sinceDt = cliArgs.since ? parseDateArg(cliArgs.since, '--since', false) : null;
    const untilDt = cliArgs.until ? parseDateArg(cliArgs.until, '--until', true) : now;
    if (sinceDt && sinceDt.getTime() > untilDt.getTime()) {
      throw new Error(`--since (${cliArgs.since}) cannot be after --until (${cliArgs.until || formatLocalDate(now)}).`);
    }
    const startLabel = cliArgs.since || '*';
    const endLabel = cliArgs.until || formatLocalDate(now);
    return {
      sinceMs: sinceDt ? sinceDt.getTime() : null,
      untilMs: untilDt.getTime(),
      label: `${startLabel}..${endLabel}`
    };
  }

  const days = cliArgs.days !== null ? cliArgs.days : lookbackDays;
  const untilMs = now.getTime();
  const sinceMs = untilMs - days * 24 * 60 * 60 * 1000;
  return {
    sinceMs,
    untilMs,
    label: `${formatLocalDate(new Date(sinceMs))}..${formatLocalDate(now)} (${days}d)`
  };
}

module.exports = {
  USAGE,
  parseCliArgs,
  resolveTimeWindow,
  formatLocalDate
};
