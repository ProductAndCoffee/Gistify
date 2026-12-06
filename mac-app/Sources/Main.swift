import Foundation
import SwiftUI

@main
enum Entry {
    static func main() {
        let args = CommandLine.arguments
        do {
            if args.count == 3, args[1] == "--run", let id = UUID(uuidString: args[2]) {
                try Worker.manual(id)
                return
            }
            if args.dropFirst().first == "--scheduled" {
                try Worker.scheduled()
                return
            }
            if args.count == 3, args[1] == "--git-credential" {
                try Git.provideCredential(action: args[2])
                return
            }
            GistifyApp.main()
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }
}

struct GistifyApp: App {
    var body: some Scene {
        WindowGroup("Gistify") {
            Dashboard()
                .frame(minWidth: 850, minHeight: 630)
        }
        .defaultSize(width: 1040, height: 760)
    }
}
