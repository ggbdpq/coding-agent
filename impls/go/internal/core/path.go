package core

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

// CheckedPath 解析已存在的路径。Windows 将目录联接标作 ModeIrregular，
// filepath.EvalSymlinks 对这些节点保留原路径，需要继续解析实际落点。
func CheckedPath(path string) (string, error) {
resolve:
	for hops := 0; hops < 64; hops++ {
		real, evalErr := filepath.EvalSymlinks(path)
		if runtime.GOOS != "windows" {
			return real, evalErr
		}
		// Windows 在路径中段遇到联接点时，EvalSymlinks 可能先报 ENOTDIR。
		// Lstat 仍能识别联接本身，解析并重试后方可接受该路径。
		if evalErr != nil {
			real = path
		}
		for dir := real; ; dir = filepath.Dir(dir) {
			info, err := os.Lstat(dir)
			if err != nil && evalErr == nil {
				return "", err
			}
			if err == nil && info.Mode()&os.ModeIrregular != 0 {
				target, err := os.Readlink(dir)
				if err != nil {
					return "", err
				}
				suffix, err := filepath.Rel(dir, real)
				if err != nil {
					return "", err
				}
				path = filepath.Join(target, suffix)
				continue resolve
			}
			if filepath.Dir(dir) == dir {
				break
			}
		}
		return real, evalErr
	}
	return "", fmt.Errorf("目录联接嵌套过深：%s", path)
}
