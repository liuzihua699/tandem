// This process runs from the download cache so Windows can release the old
// installation. It can only proceed after a positive handshake from the app.
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func application(ctx context.Context, dir string, vars ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, filepath.Join(dir, "Tandem.exe"))
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), vars...)
	return cmd
}

// Verify the actual packaged renderer and database initialization before
// touching the running installation. This profile is never the user's profile.
func probe(work string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	profile := filepath.Join(work, "probe")
	cmd := application(ctx, filepath.Join(work, "new"), "TANDEM_TEST_HIDDEN=1", "TANDEM_TEST_FIXTURES=0", "TANDEM_UPDATE_PROBE=1", "TANDEM_UPDATE_SESSION=", "TANDEM_DATA_DIR="+profile)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Run(); err != nil {
		return err
	}
	_, err := os.Stat(filepath.Join(profile, "probe-ready"))
	return err
}

func ready(work string) bool {
	_, err := os.Stat(filepath.Join(work, "started"))
	return err == nil
}
func launch(root, work string) (bool, error) {
	app := application(context.Background(), root, "TANDEM_UPDATE_SESSION="+filepath.Base(work), "TANDEM_ROLLBACK=")
	if err := app.Start(); err != nil {
		return false, err
	}
	exit := make(chan struct{})
	go func() { _ = app.Wait(); close(exit) }()
	deadline := time.NewTimer(60 * time.Second)
	tick := time.NewTicker(200 * time.Millisecond)
	defer deadline.Stop()
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			if ready(work) {
				return true, nil
			}
		case <-exit:
			if ready(work) {
				return false, nil
			}
			return false, errors.New("新版启动失败")
		case <-deadline.C:
			return true, errors.New("新版未响应，保留旧版备份")
		}
	}
}

func within(root, child string) bool {
	rel, err := filepath.Rel(root, child)
	return err == nil && filepath.IsLocal(rel)
}
func run() error {
	if len(os.Args) != 7 {
		return errors.New("无效更新参数")
	}
	root, old, newVersion, sha, profile := os.Args[1], os.Args[2], os.Args[3], os.Args[4], os.Args[5]
	pid, err := strconv.ParseUint(os.Args[6], 10, 32)
	version := regexp.MustCompile("^[0-9]+[.][0-9]+[.][0-9]+$")
	if err != nil || pid == 0 || !filepath.IsAbs(root) || !filepath.IsAbs(profile) || !version.MatchString(old) ||
		!version.MatchString(newVersion) || !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(sha) {
		return errors.New("无效更新参数")
	}
	parent, err := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return errors.New("无法确认正在运行的工作台")
	}
	defer syscall.CloseHandle(parent)
	tool, err := os.Executable()
	if err != nil {
		return err
	}
	cache := filepath.Dir(tool)
	actual, err := filepath.EvalSymlinks(root)
	data, derr := filepath.EvalSymlinks(profile)
	if err != nil || derr != nil || !strings.EqualFold(root, actual) || within(root, data) || within(root, cache) || root == filepath.Dir(root) {
		return errors.New("程序和工作台数据需要位于独立目录，请手动解压更新")
	}
	if verifyInstall(root, old) != nil {
		return errors.New("程序目录有额外文件或原文件已更改。请保留个人文件并手动解压到新目录。")
	}
	work, err := os.MkdirTemp(filepath.Dir(root), ".tandem-update-")
	if err != nil {
		return errors.New("无法写入安装目录的上级目录，请手动解压更新。")
	}
	// An unsuccessful restore or an unresponsive new version must retain its backup.
	backup := filepath.Join(work, "old")
	defer func() {
		if _, err := os.Lstat(backup); os.IsNotExist(err) {
			_ = os.RemoveAll(work)
		}
	}()
	if unpack(filepath.Join(cache, "package.zip"), filepath.Join(work, "new"), newVersion, sha) != nil {
		return errors.New("更新包解压或复验失败，请检查磁盘空间后重新下载。")
	}
	if probe(work) != nil {
		return errors.New("新版在独立目录中启动失败，当前版本保持不变。")
	}
	if _, err = fmt.Fprintln(os.Stdout, "READY"); err != nil {
		return err
	}
	confirm, err := bufio.NewReader(io.LimitReader(os.Stdin, 16)).ReadString('\n')
	if err != nil || confirm != "INSTALL\n" {
		return nil
	}
	if _, err = fmt.Fprintln(os.Stdout, "ACCEPTED"); err != nil {
		return err
	}
	_ = os.Stdin.Close()
	_ = os.Stdout.Close()
	result, err := syscall.WaitForSingleObject(parent, 90000)
	if err != nil || result != syscall.WAIT_OBJECT_0 {
		return errors.New("工作台未退出")
	}
	if verifyInstall(root, old) != nil || verifyInstall(filepath.Join(work, "new"), newVersion) != nil {
		return application(context.Background(), root, "TANDEM_ROLLBACK=1").Start()
	}
	err = swap(root, work, func() (bool, error) { return launch(root, work) })
	if err != nil {
		if verifyInstall(root, old) == nil {
			_ = application(context.Background(), root, "TANDEM_ROLLBACK=1").Start()
		}
		return err
	}
	// Delete only the unchanged portable tree after a successful UI heartbeat.
	if verifyInstall(backup, old) == nil {
		_ = os.RemoveAll(backup)
	}
	_ = os.Remove(filepath.Join(cache, "package.zip"))
	return nil
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stdout, "FAIL "+err.Error())
		os.Exit(1)
	}
}
