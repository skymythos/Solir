package navigation

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func (app *launch) swift(server string) {
	usr := filepath.Dir(filepath.Dir(server))
	env, options := app.tool.Env, app.options
	app.tool.PrepareRuntime = func(temp string) error {
		options["generatedFilesPath"] = temp
		options["backgroundIndexing"] = false
		flags := []string{"-module-cache-path", filepath.Join(temp, "modules")}
		env["SWIFT_MODULECACHE_PATH"] = filepath.Join(temp, "swift")
		env["CLANG_MODULE_CACHE_PATH"] = filepath.Join(temp, "clang")
		if runtime.GOOS == "darwin" {
			sdk, err := prepareAppleToolchain(usr, temp, env)
			if err != nil {
				return err
			}
			flags = append(flags, "-sdk", sdk)
		}
		options["fallbackBuildSystem"] = object{"swiftCompilerFlags": flags}
		options["swiftPM"] = object{"swiftCompilerFlags": flags, "scratchPath": filepath.Join(temp, "build")}
		return nil
	}
}

func appleSDK(usr string) string {
	if developer, _, ok := strings.Cut(usr, "/Toolchains/"); ok {
		return filepath.Join(developer, "Platforms", "MacOSX.platform", "Developer", "SDKs", "MacOSX.sdk")
	}
	return filepath.Join(filepath.Dir(usr), "SDKs", "MacOSX.sdk")
}

func appleSourceKit(usr string) string {
	return filepath.Join(usr, "lib", "sourcekitdInProc.framework", "sourcekitdInProc")
}

func appleToolchainReady(usr string) bool {
	info, err := os.Stat(appleSDK(usr))
	if err != nil {
		return false
	}
	return info.IsDir() && regularFile(appleSourceKit(usr)) && regularFile(filepath.Join(usr, "bin", "swiftc"))
}

func swiftRuntime(path string) string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	server, err := filepath.EvalSymlinks(path)
	if err != nil || !appleToolchainReady(filepath.Dir(filepath.Dir(server))) {
		return "Swift (SourceKit, macOS SDK)"
	}
	return ""
}

func prepareAppleToolchain(usr, temp string, env map[string]string) (string, error) {
	if !appleToolchainReady(usr) {
		return "", ErrUnavailable
	}
	sdk := appleSDK(usr)
	dir := filepath.Join(temp, "toolchain", "usr")
	bin, lib := filepath.Join(dir, "bin"), filepath.Join(dir, "lib", "sourcekitd.framework")
	if err := os.MkdirAll(bin, 0700); err != nil {
		return "", err
	}
	if err := os.MkdirAll(lib, 0700); err != nil {
		return "", err
	}
	if err := os.Symlink(appleSourceKit(usr), filepath.Join(lib, "sourcekitd")); err != nil {
		return "", err
	}
	for _, path := range []string{"bin/swiftc", "bin/swift", "lib/libSwiftSourceKitClientPlugin.dylib", "lib/libSwiftSourceKitPlugin.dylib", "lib/libIndexStore.dylib", "lib/swift"} {
		if err := os.Symlink(filepath.Join(usr, path), filepath.Join(dir, path)); err != nil {
			return "", err
		}
	}
	env["SOURCEKIT_TOOLCHAIN_PATH"] = dir
	env["CFFIXED_USER_HOME"] = temp
	env["SDKROOT"] = sdk
	env["PATH"] = bin + ":" + env["PATH"]
	return sdk, nil
}
