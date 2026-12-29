package core

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"gcode/internal/kernel"
	"os"
	"path/filepath"
	"slices"
)

func sameContent(file string, want []byte) error {
	real, err := CheckedPath(file)
	if err != nil || !sameDirectory(real, file) {
		return fmt.Errorf("路径已变更：%s", file)
	}
	data, err := os.ReadFile(file)
	if err != nil || !bytes.Equal(data, want) {
		return fmt.Errorf("文件已被其他操作修改：%s", file)
	}
	return nil
}

// 使用同目录临时文件，写入失败时原文件保持不变。
func replaceContent(path string, data []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".gcode-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(mode.Perm())
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func restore(c kernel.Change) error {
	if err := sameContent(c.Path, c.After); err != nil {
		return err
	}
	if !c.Existed {
		return os.Remove(c.Path)
	}
	return replaceContent(c.Path, c.Before, c.Mode)
}

// ApplyChanges 所有预验结束后才开始写入。失败时仅回滚仍等于本次写入的文件。
func ApplyChanges(ctx context.Context, changes []kernel.Change) error {
	batch := newEventID()
	for i := range changes {
		c := &changes[i]
		c.Batch = batch
		c.Mode = 0644
		info, err := os.Stat(c.Path)
		if err == nil {
			if !info.Mode().IsRegular() || !c.Existed {
				return fmt.Errorf("目标已变化：%s", c.Path)
			}
			c.Mode = info.Mode()
		} else if c.Existed || !os.IsNotExist(err) {
			return err
		}
	}
	for i, c := range changes {
		var err error
		if ctx != nil {
			err = ctx.Err()
		}
		if err == nil {
			if c.Existed {
				err = sameContent(c.Path, c.Before)
			} else if _, e := os.Lstat(c.Path); !os.IsNotExist(e) {
				err = fmt.Errorf("文件已存在：%s", c.Path)
			}
		}
		if err == nil {
			err = replaceContent(c.Path, c.After, c.Mode)
		}
		if err != nil {
			for _, prev := range slices.Backward(changes[:i]) {
				err = errors.Join(err, restore(prev))
			}
			return err
		}
	}
	if app := AppFromContext(ctx); app != nil {
		for _, c := range changes {
			if len(c.Before) <= 1<<20 {
				app.Journal = append(app.Journal, c)
			}
		}
	}
	return nil
}

func UndoFile(app *kernel.App, absolute string) (string, error) {
	var combined *kernel.Change
	for _, c := range app.Journal {
		if !sameDirectory(absolute, c.Path) {
			continue
		}
		if combined == nil {
			combined = &c
			continue
		}
		if !bytes.Equal(combined.After, c.Before) {
			return "", errors.New("文件在两次修改间被其他操作改动")
		}
		combined.After = c.After
	}
	if combined == nil {
		return "", nil
	}
	if _, err := os.Lstat(absolute); combined.Existed || !os.IsNotExist(err) {
		if err := restore(*combined); err != nil {
			return "", err
		}
	}
	app.Journal = slices.DeleteFunc(app.Journal, func(c kernel.Change) bool { return sameDirectory(absolute, c.Path) })
	return combined.Path, nil
}

func UndoLast(app *kernel.App) (string, error) {
	if len(app.Journal) == 0 {
		return "", nil
	}
	last := app.Journal[len(app.Journal)-1]
	for _, c := range slices.Backward(app.Journal) {
		if c.Batch != last.Batch {
			break
		}
		if err := sameContent(c.Path, c.After); err != nil {
			return "", err
		}
	}
	for len(app.Journal) > 0 {
		c := app.Journal[len(app.Journal)-1]
		if c.Batch != last.Batch {
			break
		}
		if err := restore(c); err != nil {
			return "", err
		}
		app.Journal = app.Journal[:len(app.Journal)-1]
	}
	return last.Path, nil
}
