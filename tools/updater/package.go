package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const manifest = "tandem-install.json"
const maxBytes = 1100 << 20
const maxEntries = 4096

type inventory struct {
	Product string
	Version string
	Files   map[string]string
}

func verifyHash(file io.Reader, expected string) error {
	h := sha256.New()
	if _, err := io.Copy(h, file); err != nil {
		return err
	}
	if hex.EncodeToString(h.Sum(nil)) != expected {
		return errors.New("文件校验失败")
	}
	return nil
}

// A portable folder can also contain the user's work. Only a pristine installation
// with an exact inventory is eligible for a directory swap.
func verifyInstall(root, version string) error {
	raw, err := os.ReadFile(filepath.Join(root, manifest))
	if err != nil {
		return err
	}
	var pkg inventory
	if len(raw) > 2<<20 || json.Unmarshal(raw, &pkg) != nil || pkg.Product != "Tandem" || pkg.Version != version ||
		len(pkg.Files) > maxEntries || pkg.Files["Tandem.exe"] == "" || pkg.Files["resources/app.asar"] == "" || pkg.Files["resources/TandemUpdate.exe"] == "" {
		return errors.New("安装目录标识无效")
	}
	dirs := map[string]bool{".": true}
	for file := range pkg.Files {
		for i, ch := range file {
			if ch == '/' {
				dirs[file[:i]] = true
			}
		}
	}
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		name = filepath.ToSlash(name)
		if entry.IsDir() && dirs[name] {
			return nil
		}
		if !entry.Type().IsRegular() {
			return errors.New("安装目录含有其他目录或链接")
		}
		if name == manifest {
			return nil
		}
		expected, ok := pkg.Files[name]
		if !ok {
			return errors.New("安装目录含有其他文件")
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()
		delete(pkg.Files, name)
		return verifyHash(f, expected)
	})
	if err != nil {
		return err
	}
	if len(pkg.Files) > 0 {
		return errors.New("安装文件不完整")
	}
	return nil
}

func validPath(name string) bool {
	if !fs.ValidPath(name) || name == "." || !filepath.IsLocal(name) || strings.ContainsAny(name, "\\:") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if strings.TrimRight(part, " .") != part {
			return false
		}
	}
	return true
}
func unpack(archive, dest, version, hash string) error {
	// Read the checksum and ZIP from one handle. Never extract an unverified transfer.
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 512<<20 {
		return errors.New("更新包大小异常")
	}
	if err = verifyHash(f, hash); err != nil {
		return err
	}
	z, err := zip.NewReader(f, stat.Size())
	if err != nil {
		return err
	}
	if len(z.File) > maxEntries {
		return errors.New("更新包文件数异常")
	}
	if err = os.Mkdir(dest, 0700); err != nil {
		return err
	}
	prefix := "Tandem-" + version + "-win32-x64/"
	seen := map[string]bool{}
	remaining := uint64(maxBytes)
	for _, entry := range z.File {
		if entry.Name == prefix && entry.Mode().IsDir() {
			continue
		}
		name, ok := strings.CutPrefix(entry.Name, prefix)
		name = strings.TrimSuffix(name, "/")
		key := strings.ToLower(name)
		if !ok || !validPath(name) || seen[key] || entry.UncompressedSize64 > remaining {
			return errors.New("更新包路径或大小异常")
		}
		seen[key] = true
		remaining -= entry.UncompressedSize64
		path := filepath.Join(dest, filepath.FromSlash(name))
		if entry.Mode().IsDir() {
			if err = os.MkdirAll(path, 0700); err != nil {
				return err
			}
			continue
		}
		if !entry.Mode().IsRegular() {
			return errors.New("更新包含链接或特殊文件")
		}
		if err = extractFile(entry, path); err != nil {
			return err
		}
	}
	return verifyInstall(dest, version)
}

func extractFile(entry *zip.File, path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	src, err := entry.Open()
	if err != nil {
		return err
	}
	defer src.Close()
	out, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	n, writeErr := io.Copy(out, io.LimitReader(src, int64(entry.UncompressedSize64)+1))
	if err = out.Close(); err != nil {
		return err
	}
	if writeErr != nil {
		return writeErr
	}
	if uint64(n) != entry.UncompressedSize64 {
		return errors.New("解压大小异常")
	}
	return nil
}
