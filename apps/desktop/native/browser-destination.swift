import Darwin
import Foundation

final class BrowserDestination {
    let partial: URL
    private let chosen: URL
    private let directory: String
    private let parent: Int32
    private let staging: Int32
    private var discarded = false

    init(chosen: URL) throws {
        let folder = chosen.deletingLastPathComponent().resolvingSymlinksInPath()
        let root = open(folder.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
        guard root >= 0 else { throw CocoaError(.fileWriteNoPermission) }
        let name = ".solir-" + UUID().uuidString
        guard mkdirat(root, name, 0o700) == 0 else {
            close(root)
            throw CocoaError(.fileWriteNoPermission)
        }
        let stage = openat(root, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
        guard stage >= 0 else {
            unlinkat(root, name, AT_REMOVEDIR)
            close(root)
            throw CocoaError(.fileWriteNoPermission)
        }
        self.parent = root
        self.staging = stage
        self.directory = name
        self.chosen = folder.appendingPathComponent(chosen.lastPathComponent)
        self.partial = folder.appendingPathComponent(name, isDirectory: true).appendingPathComponent("partial")
    }

    deinit {
        if !discarded { discard() }
        close(staging)
        close(parent)
    }

    private func sameDirectory() -> Bool {
        var actual = stat(), expected = stat()
        guard fstat(staging, &expected) == 0, fstatat(parent, directory, &actual, AT_SYMLINK_NOFOLLOW) == 0 else { return false }
        return actual.st_dev == expected.st_dev && actual.st_ino == expected.st_ino
    }

    @discardableResult
    func discard() -> Bool {
        if discarded { return true }
        guard sameDirectory() else { return false }
        guard unlinkat(staging, "partial", 0) == 0 || errno == ENOENT else { return false }
        discarded = unlinkat(parent, directory, AT_REMOVEDIR) == 0
        return discarded
    }

    func publish() throws -> URL {
        var info = stat()
        guard !discarded, sameDirectory(), fstatat(staging, "partial", &info, AT_SYMLINK_NOFOLLOW) == 0,
              info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1 else { throw CocoaError(.fileReadUnknown) }
        for index in 0...99 {
            let candidate = availableName(index)
            if renameatx_np(staging, "partial", parent, candidate.lastPathComponent, UInt32(RENAME_EXCL)) == 0 {
                return candidate
            }
            if errno != EEXIST { throw CocoaError(.fileWriteUnknown) }
        }
        throw CocoaError(.fileWriteFileExists)
    }

    private func availableName(_ index: Int) -> URL {
        if index == 0 { return chosen }
        let leaf = chosen.deletingPathExtension().lastPathComponent + " (\(index))"
        var candidate = chosen.deletingLastPathComponent().appendingPathComponent(leaf)
        if !chosen.pathExtension.isEmpty { candidate.appendPathExtension(chosen.pathExtension) }
        return candidate
    }
}
