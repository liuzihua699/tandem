package main

import (
	"errors"
	"os"
	"path/filepath"
	"time"
)

// Chromium child processes and antivirus scanners may briefly hold DLL handles.
func move(from, to string) error {
	if _, err := os.Lstat(to); !os.IsNotExist(err) {
		return errors.New("目标目录已存在")
	}
	var err error
	for n := 0; n < 50; n++ {
		err = os.Rename(from, to)
		if err == nil || os.IsNotExist(err) {
			return err
		}
		time.Sleep(200 * time.Millisecond)
	}
	return err
}

// A live, unresponsive process must never be killed to force a rollback.
func swap(current, work string, launch func() (bool, error)) error {
	backup := filepath.Join(work, "old")
	next := filepath.Join(work, "new")
	if err := move(current, backup); err != nil {
		return err
	}
	err := move(next, current)
	if err == nil {
		var alive bool
		alive, err = launch()
		if err == nil || alive {
			return err
		}
		if problem := move(current, next); problem != nil {
			return errors.Join(problem, err)
		}
	}
	return errors.Join(err, move(backup, current))
}
