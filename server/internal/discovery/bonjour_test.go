package discovery

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestInstanceNames(t *testing.T) {
	long := strings.Repeat("é", 100)
	for in, want := range map[string]string{"Den": "Den", "": fallbackName, "  \r\n": fallbackName, "Living\nroom": "Living room", long: long[:62]} {
		if got := instance(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

// fakeDNSSD logs each registration's pid and bracketed arguments, then
// lingers like dns-sd.
func fakeDNSSD(t *testing.T) (bin, log string) {
	t.Helper()
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "dns-sd"), filepath.Join(dir, "calls")
	script := "#!/bin/sh\necho $$ >> " + log + ".pids\nprintf '<%s>' \"$@\" >> " + log + "\necho >> " + log + "\nexec sleep 30\n"
	//nolint:gosec // a fake tool must be executable
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

// pids returns the pids the fake tool recorded, and kills any still running
// when the test ends.
func pids(t *testing.T, log string) []int {
	t.Helper()
	b, _ := os.ReadFile(log + ".pids") //nolint:gosec // test temp path
	var out []int
	for _, f := range strings.Fields(string(b)) {
		pid, err := strconv.Atoi(f)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
		out = append(out, pid)
	}
	return out
}

func alive(pid int) bool { return !errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) }

// calls waits for at least want registrations and returns them.
func calls(t *testing.T, log string, want int) []string {
	t.Helper()
	for range 200 {
		b, _ := os.ReadFile(log) //nolint:gosec // test temp path
		if lines := strings.Split(strings.TrimSpace(string(b)), "\n"); len(lines) >= want && lines[0] != "" {
			return lines
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("fewer than %d registrations", want)
	return nil
}

func TestAdvertiseRegistersAndFollowsTheName(t *testing.T) {
	bin, log := fakeDNSSD(t)
	var mu sync.Mutex
	current := "Den"
	name := func() string { mu.Lock(); defer mu.Unlock(); return current }
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); Advertise(ctx, bin, 8484, name, 20*time.Millisecond) }()

	if got := calls(t, log, 1)[0]; got != "<-R><Den><_rabbit-ears._tcp><.><8484>" {
		t.Fatalf("%q", got)
	}
	mu.Lock()
	current = `Bo's "den" $HOME`
	mu.Unlock()
	if got := calls(t, log, 2)[1]; got != `<-R><Bo's "den" $HOME><_rabbit-ears._tcp><.><8484>` {
		t.Fatalf("%q", got)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Advertise did not stop with its context")
	}
	for _, pid := range pids(t, log) {
		if alive(pid) {
			t.Errorf("dns-sd %d outlived Advertise", pid)
		}
	}
}

// helperDNSSD names the fake tool when the test binary runs as a server
// that TestAdvertiserDiesWithTheServer kills.
const helperDNSSD = "DISCOVERY_HELPER_DNS_SD"

func TestAdvertiserDiesWithTheServer(t *testing.T) {
	if bin := os.Getenv(helperDNSSD); bin != "" {
		Advertise(context.Background(), bin, 8484, func() string { return "Den" }, time.Hour)
		return
	}
	bin, log := fakeDNSSD(t)
	//nolint:gosec // re-executes this test binary
	server := exec.Command(os.Args[0], "-test.run=^TestAdvertiserDiesWithTheServer$")
	server.Env = append(os.Environ(), helperDNSSD+"="+bin)
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	calls(t, log, 1)
	advertiser := pids(t, log)[0]
	if err := server.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = server.Wait()
	for range 300 {
		if !alive(advertiser) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("dns-sd %d outlived the killed server", advertiser)
}

func TestAdvertiseWithoutTheToolReturns(t *testing.T) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		Advertise(context.Background(), "no-such-dns-sd", 1, func() string { return "" }, time.Hour)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("kept waiting for a tool that is not there")
	}
}
