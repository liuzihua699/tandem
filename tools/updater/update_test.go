package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func digest(b []byte) string { data := sha256.Sum256(b); return hex.EncodeToString(data[:]) }
func fakeFiles(t *testing.T, version string) map[string][]byte {
	files := map[string][]byte{"Tandem.exe": []byte(version), "resources/app.asar": []byte("renderer"), "resources/TandemUpdate.exe": []byte("updater"), "快速开始.txt": []byte("Tandem")}
	hashes := map[string]string{}
	for k, b := range files {
		hashes[k] = digest(b)
	}
	data, err := json.Marshal(map[string]any{"product": "Tandem", "version": version, "files": hashes})
	check(t, err)
	files["tandem-install.json"] = data
	return files
}
func installFixture(t *testing.T, path, version string) {
	for k, b := range fakeFiles(t, version) {
		file := filepath.Join(path, k)
		check(t, os.MkdirAll(filepath.Dir(file), 0755))
		check(t, os.WriteFile(file, b, 0644))
	}
}
func pack(t *testing.T, path, extra string) string {
	f, err := os.Create(path)
	check(t, err)
	z := zip.NewWriter(f)
	for k, b := range fakeFiles(t, "1.10.0") {
		entry, err := z.Create("Tandem-1.10.0-win32-x64/" + k)
		check(t, err)
		_, err = entry.Write(b)
		check(t, err)
	}
	if extra != "" {
		_, err = z.Create(extra)
		check(t, err)
	}
	check(t, z.Close())
	check(t, f.Close())
	data, err := os.ReadFile(path)
	check(t, err)
	return digest(data)
}
func TestPackage(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "new.zip")
	hash := pack(t, path, "")
	check(t, unpack(path, filepath.Join(root, "ok"), "1.10.0", hash))
	if unpack(path, filepath.Join(root, "fake"), "1.10.0", digest(nil)) == nil {
		t.Fatal("wrong hash accepted")
	}
	if unpack(path, filepath.Join(root, "fake"), "2.0.0", hash) == nil {
		t.Fatal("wrong package accepted")
	}
	for _, extra := range []string{"../outside", "evil.exe", "Tandem-1.10.0-win32-x64/../outside", "Tandem-1.10.0-win32-x64/CON.txt", "Tandem-1.10.0-win32-x64/a:b", "Tandem-1.10.0-win32-x64/tandem.EXE", "Tandem-1.10.0-win32-x64/resources/hidden.js", "Tandem-1.10.0-win32-x64/x\\..\\hidden.js"} {
		hash = pack(t, path, extra)
		if unpack(path, filepath.Join(t.TempDir(), "test"), "1.10.0", hash) == nil {
			t.Fatal("unsafe entry accepted", extra)
		}
	}
}
func TestKeepUserFiles(t *testing.T) {
	dir := t.TempDir()
	installFixture(t, dir, "1.9.0")
	check(t, verifyInstall(dir, "1.9.0"))
	check(t, os.WriteFile(filepath.Join(dir, "my-work.md"), []byte("important"), 0600))
	if verifyInstall(dir, "1.9.0") == nil {
		t.Fatal("user data was not detected")
	}
	check(t, os.Remove(filepath.Join(dir, "my-work.md")))
	check(t, os.WriteFile(filepath.Join(dir, "Tandem.exe"), []byte("other"), 0600))
	if verifyInstall(dir, "1.9.0") == nil {
		t.Fatal("modified executable accepted")
	}
}
func TestSwapAndRollback(t *testing.T) {
	for _, fault := range []string{"", "launch", "moved", "destination", "timeout"} {
		t.Run("fault-"+fault, func(t *testing.T) {
			base := t.TempDir()
			current := filepath.Join(base, "Tandem path")
			job := filepath.Join(base, "work")
			next := filepath.Join(job, "new")
			installFixture(t, current, "1.9.0")
			installFixture(t, next, "1.10.0")
			if fault == "moved" {
				check(t, os.Rename(next, filepath.Join(base, "gone")))
			}
			if fault == "destination" {
				check(t, os.MkdirAll(filepath.Join(job, "old", "occupied"), 0700))
			}
			err := swap(current, job, func() (bool, error) {
				check(t, verifyInstall(current, "1.10.0"))
				if fault == "launch" {
					return false, errors.New("launch failed")
				}
				if fault == "timeout" {
					return true, errors.New("no response")
				}
				return true, nil
			})
			if fault == "" {
				check(t, err)
				check(t, verifyInstall(current, "1.10.0"))
				return
			}
			if err == nil {
				t.Fatal("expected failure")
			}
			if fault == "timeout" {
				check(t, verifyInstall(filepath.Join(job, "old"), "1.9.0"))
				return
			}
			check(t, verifyInstall(current, "1.9.0"))
		})
	}
}
