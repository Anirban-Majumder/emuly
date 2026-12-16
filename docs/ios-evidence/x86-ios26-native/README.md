# iOS 26.5 x86_64 (no translation) in a codespace: findings, 12 Dec 2026

Plan: [docs/ios-x86-speed-plan.md](../../ios-x86-speed-plan.md), step 1.

## Setup

- Codespace: account asmitapramanick, repo `asmitapramanick/iossim-test`, 4 cores, 16 GB, devcontainer
  `"privileged": true` (Darling needs CAP_SYS_ADMIN). Stopped on 12 Dec, about 01:30 IST. `/tmp` is kept on stop
  only if the codespace is not rebuilt; re-run the setup if it is gone.
- x86sim release `v0.1.0-pre2` AppImage (tag bd478994, before commit 32c0e84 removed the x86_64 path). Its payload has
  every x86_64 helper (simhost, SimFramebuffer, SimulatorHID, iosurfaced, ...), Darling, `ipsw` and `7z`.
- Runtime: iOS 26.5 RC 23F73 **universal** (x86_64 + arm64), from Apple's catalogue, no login. 10.6 GB download in
  about 70 s, 24 GB unpacked. Setup script: `x86setup.sh` (patches `runtime-fetch.py` to pick 26.x and the x86_64
  asset).
- Boot: `boot.sh` (env), `fix3.sh` (stop + boot). Demo + recording: `demo.sh`.

## Fixes needed, in order

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | `darling: Permission denied`, `ln: ... Permission denied` | `/opt/x86code` mode 700, tree owned by root | `chmod 755 /opt/x86code{,/darling}`, tree owned by the user, `bin/darling` root 4755 |
| 2 | mdnsresponder crash | no `dns` module | `apt install python3-dnspython` |
| 3 | `Cannot mount overlay: Invalid argument` | Darling prefix `~/.darling` is on the container overlay; overlay upper dir on overlay is not allowed | `DPREFIX=X86SIM_DPREFIX=/tmp/dprefix` (ext4) |
| 4 | dyld cache build fails the same way | its prefix is `~/scratch/...` | `X86SIM_SCRATCH=/tmp/scratch X86SIM_CACHE_PREFIX=/tmp/cache-prefix`; the command is `x86sim cache build` (not `dyldcache build`); 108 s, 4.4 GB |
| 5 | **Every boot hangs, no frame, launchd log stops at ~260 lines** | **Deadlock.** launchd_sim logs into the simulator syslog socket (`.../SimDevice.<udid>/syslogsock`, unix dgram). syslogd has not checked in yet, so nobody reads it. Send-Q fills at 213504 bytes (Linux default wmem), launchd_sim blocks in `sendto` (`sock_alloc_send_pskb`), and syslogd waits for launchd_sim to hand it the socket. Every other process waits on launchd. | `sysctl net.core.{w,r}mem_{default,max}=33554432 net.unix.max_dgram_qlen=100000`. The iOS 27 test (SpringBoard loop, launchd log stopping early) shows the same sign: retest it with this sysctl. |
| 6 | `framecheck` and `simrecord` see no frames | simfb's default ring path `/Volumes/SystemRoot/dev/shm/...` does not reach the host's `/dev/shm` | patch `mksimdevice.py` to pass `SIMFB_RING` for x86_64 too (`ringpatch.py`), `SIMFB_RING=/Volumes/SystemRoot/tmp/x86code-simfb.ring`, `SIMFB_RING_LINUX=/tmp/x86code-simfb.ring` |
| 7 | `Failed to connect to bus` | installing ffmpeg pulled in `systemd-run`; `limited.sh` then uses it | `X86SIM_IO_MAX=0` |

Note: `X86CODE_METAL=0` is the documented software-render switch. `X86CODE_METAL=` (empty) also works.

## Results

- **Boot to home screen: 66 s** (boot 10, warm dyld cache, CPU rendering). First good boot: 3 min 15 s. RAM about
  3.8 GB used.
- Home screen: `home.png`. Settings opens with `x86sim app com.apple.Preferences`: `c.png`.
- A "Allow widgets from Maps to use your location?" alert sits over everything. The software renderer draws it with
  no glass background, so the screen only looks dimmed. `seedperms` did not pre-answer it.

## Open problem: the screen almost never redraws

- The frame ring gets about **1 frame every 25 s** (49 frames in about 4 min). `demo.mp4`: 45 s, 6 frames.
- Touches reach SimulatorHID (`simhid: touch down/up` in backboardd's log), but nothing changes on screen, and the
  "Don't Allow" tap and Home press showed no effect.
- No socket is full, no process is busy (backboardd about 12% CPU), no crash.
- Guess: CoreAnimation's render server gets no regular vsync / display-link tick in the software-render path, so it
  commits only on rare timers. simfb's own pacing (`SIMFB_HZ`, default 60) is not the limit.
- Next steps:
  1. gdb backboardd threads (as for launchd_sim, `logs/launchd_sim-stacks.txt`), map addresses with the dyld cache
     (`ipsw dyld a2s`), find what the render thread waits on.
  2. Read simfb.c vsync / `SFBSwapchain` present path and x86sim `docs/METAL.md` "software renderer" notes.
  3. Try `X86CODE_METAL` unset with lavapipe (mesa-vulkan-drivers is installed) as a CPU Vulkan device for mtlvk.

## Update, 15 Dec 2026: touch works, 25 to 32 fps, still not reliable

Update, 16 Dec 2026: the stop after a few minutes is found and fixed, see "Found, 16 Dec 2026" below.

New codespace (4 cores, 16 GB, kernel 6.8.0-1070-azure), set up with `phone/scripts/ios-x86/setup.sh`.

**Fixed**

- **Touch and Home.** pre2's `SimulatorHID` gives its touchscreen a `displayUUID` (added for iOS 27) and marks
  it built-in. iOS 26.5's backboardd drops every digitizer event from such a service. With os_log on it prints
  `[TouchEvents] ignoring digitizer event for display x86Code-main-display from unsupported service`. Fix: rename
  the key in the binary (file offset 0x260e, `displayUUID` to `displayUUIX`); `setup.sh` does it. The source fix is
  to leave out `displayUUID` in `host/simhid/simhid.m` for x86_64 iOS 26. Do not turn on os_log for backboardd:
  the first accepted touch then hangs its input thread.
- **The Maps location alert.** It shows about 2 min after boot and takes every touch. `IncidentalUseMode = 2` in
  the Maps entry of `locationd/clients.plist` answers it (`seed-location.py`; tested: no alert, the widget draws).
- **`SIMFB_HZ` had no effect on x86_64.** `mksimdevice.py` copied it only for arm64. Patched with the ring path.
- **A codespace start puts a default ACL back on `/tmp`**; Darling then cannot make its prefix. `setup.sh sysctl`
  removes it.

**Faster**

| Renderer | Size | Scroll |
|---|---|---|
| iOS software renderer (`X86CODE_METAL=0`) | 1179x2556, 3x | 12 to 17 fps |
| Metal on lavapipe (`X86CODE_METAL=all`) | 1179x2556, 3x | 15 to 19 fps |
| Metal on lavapipe | 786x1704, 2x (`X86SIM_SCALE=2`, our patch) | 25 to 32 fps |

Boot to home 48 to 71 s warm. First frame 95 to 320 ms after a swipe. About 3.9 GB RAM. The 2x size shows a few
striped columns at the right edge of the wallpaper.

**The screen stops changing (as understood on 15 Dec; the cause is in the next section)**

- "1 frame every 25 s" is not constant. With the software renderer, 2 boots of 5 were fine (4,900 frames during
  the first boot) and 3 drew 19 to 28 frames and then nothing. With Metal, drawing goes on longer, but app
  launches and Home stop drawing. A boot that passes `boot.sh`'s check (Settings opens, Home draws) was stuck
  again 150 s later, with no alert on screen. So a retry at boot is not enough.
- In a stuck phone the machine is about 90% idle. `submits` equals `frames` in the ring, so CoreAnimation does
  not present; simfb drops nothing. SpringBoard's main thread (and a backboardd thread) sit in `recvmsg`: a
  synchronous XPC call that waits for a Mach reply. Services seen: `com.apple.accessibility.axassetsd.service`,
  `com.apple.appprotectiond.read` (then appprotectiond waits on `com.apple.dmd`), `com.apple.metal.simulator`,
  `com.apple.PowerManagement.control`, `com.apple.frontboard.systemappservices`. launchd logs "failed lookup" for
  most of them: pre2 does not start these daemons, and some have no job in the simulator runtime at all.
- Not the cause here: the VM clock (boot time minus monotonic is 0), a full socket, a busy process.

**Tried, did not fix it**

| Change | Result |
|---|---|
| Start `axassetsd` and `appprotectiond` | 2 good boots of 6 |
| Also start dmd, donotdisturbd, linkd, pointeruid | no home screen in 300 s |
| `X86CODE_METAL=refuse` (metalhostd holds the Metal names) | stuck |
| darlingserver `3b4de98` (pre2's pin) plus upstream fixes 757f254, 49d3107, 48e647f, d4f4c8b (lost reply after a signal) | 0 of 5 boots passed; no better than the stock binary |

**Found, 16 Dec 2026: not the kernel. A deadlock in Darling's `mldr` when launchd spawns a process**

Test on a newer kernel: a KVM VM inside the codespace (Ubuntu 26.04, Linux 7.0.0-48, 4 vCPU, 10 GB), same scripts.
The phone stopped there too: 4 of 5 boots, 133 to 694 s after the home screen. Turning x86sim's jetsam stand-in off
(`X86SIM_JETSAM=0`) did not help: 2 of 2 stopped.

Cause, seen with gdb and `/proc` in every stuck boot:

- `launchd.log` ends with `com.apple.cloudd ... service state: spawning` and `launching: ipc (mach)`.
- launchd_sim has a forked child that never reaches exec. The child waits on a mutex in
  `socket_bitmap_put` (`src/startup/mldr/mldr.c:843`). No thread owns that mutex.
- launchd_sim waits in `posix_spawnp` for that child, on its serial queue. So every later launchd request gets no
  reply. SpringBoard, runningboardd and others then block in `xpc_pipe_routine` at their next lookup.
- Why: Darling forks with the raw syscall (`sys_fork` in libsystem_kernel), so no fork handler runs. Each thread
  takes mldr's `socket_bitmap` mutex when it starts and exits. If one holds it at the fork, the child inherits it
  locked, and the child needs it to close the parent's RPC sockets.
- Why so often: `cloudd` crashes at every start (see below) and launchd spawns it again, 17 times in 15 min.
  Each spawn is a chance to hit the race. Jetsam never killed cloudd.
- The "failed lookup" lines for missing daemons are in good boots too. They are not the cause.

Fix: `phone/scripts/ios-x86/mldr-fork-safe-bitmap.patch`, built and installed by `setup.sh`
(`build-mldr.sh`; the shipped binary is kept as `mldr.orig`). The child makes the mutex a fresh one before it
uses the bitmap, and the bitmap is allocated once so the child never calls malloc there. x86sim fixed the same bug
later in x86sim/darling `be070f543` (13 Nov 2026); that commit also changes libsystem_kernel, ours needs only mldr.

Soaks with the patched mldr: jetsam on, one action every 25 s (open Settings, swipe, swipe, Home), 15 min each.

| Where | Boots | Stopped | cloudd respawns per boot | Home screen after |
|---|---|---|---|---|
| VM, Linux 7.0.0-48, shipped mldr | 5 | 4 | stopped at respawn 3 to 16 | 50 to 197 s |
| VM, Linux 7.0.0-48, patched | 4 | 0 | 17 | 52 to 57 s |
| Codespace, Linux 6.8.0-1070-azure, patched | 3 | 0 | 17 | 49 s (first after setup: 166 s) |
| Codespace, Linux 6.8.0-1070-azure, shipped mldr (control) | 1 | 1, after 89 s, at cloudd respawn 13 | | 51 s |

- The control boot in the codespace showed the same stuck child in `socket_bitmap_put` and the same end of
  `launchd.log`.
- `boot.sh` passed on the first try in all 7 patched boots. With the shipped mldr the control needed 5 tries
  (3 failed the check, 1 had no home screen), and 3 of 5 VM runs needed 2 or 3.
- Scroll in the codespace, warm boots, best 1 s of each of 32 swipes: 8 to 37 fps; 20 of them 15 to 20.
- 15 of 239 actions of the patched soaks drew no frame in their 5 to 6 s window (14 Home presses; 1 launch of Settings when it was already open), never twice in a row. Home often
  needs 2 to 4 s for its first frame, so these may be slow, not lost. Not checked.

Not tested: runs longer than 15 min, real app use, the iOS 27.2 path, and whether x86sim 0.15.2's stop in this
codespace had the same cause.

**Open: cloudd crashes at every start**

launchd reports SIGILL, but it is an uncaught exception, not a CPU feature. `com.apple.cloudd.log` shows
`NSInvalidArgumentException: -[NSPlaceholderString initWithUTF8String:]: NULL cString` from CloudKit. The call site
in the dyld cache calls `dyld_shared_cache_file_path()` and passes the result to `initWithUTF8String:`. So that
function seems to return NULL under pre2 (not confirmed by a direct call). One VM boot with `com.apple.cloudd`
taken out of `rundev.sh`'s job list ran 15 min without a stop; clients then get failed lookups for cloudd names.
We do not ship that change.

**Next**

1. Run longer soaks (hours) and real app flows with the patched mldr.
2. Fix the cloudd crash (make `dyld_shared_cache_file_path()` return the cache path), or leave cloudd out.
3. Check x86sim/darling `15b7f4b5e` ("mldr: never replace an open descriptor when placing RPC sockets"). pre2's
   `socket_bitmap_put` shrink loop looks able to drop a bit that is still in use. Not confirmed, not backported.
4. Or port the x86_64 path to a current x86sim (it has about 2,300 commits of Darling fixes after pre2, with both
   mldr fixes).
5. Then: snapshot a booted phone, trim daemons, and connect Emuly's runner and stream.

## Files

- `phone/scripts/ios-x86/`: the current setup, boot and measuring scripts. The scripts below are the first run's.

- `x86setup.sh`, `boot.sh`, `fix*.sh`, `demo.sh`, `ringpatch.py`, `mksimdevice.patch`: scripts as run.
- `logs/`: setup log, boot output, darlingserver log, launchd_sim stacks, kept logs of the failed boots.
