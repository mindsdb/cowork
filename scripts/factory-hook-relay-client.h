// The checkout's Electron process owns the sidecar connection. The native
// client passes one hook to that process on its account-private socket: a
// Claude hook by its session folder, whose credential the relay reads there,
// or a Codex hook with the credential cowork-hook's shim pipes to fd 3.
//
// This header holds the whole client but for what each system does its own
// way. factory-hook-relay-client.m (macOS) and
// factory-hook-relay-client-linux.c (Linux) define, before they include it:
//   OutputWatchEvents  the poll events that go with watch_output()'s fd
//   ConnectQueueFull   connect's error when the relay's queue has no room
//   ColdSwitches       how many switches follow --cowork-factory-hook
// and, after it, the functions declared under "Each system's own" below.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* How long the client waits for a hook's answer, from its start: a Claude
   PermissionRequest up to a day, SessionEnd briefly, a Claude PostToolUse
   for ExitPlanMode PlanStopMs, since its answer may stop the agent for a
   restart, and any other hook ObservationMs
   (src/main/factory/cowork-hook.ts's deadlineMs, PLAN_STOP_DEADLINE_MS and
   OBSERVATION_DEADLINE_MS). */
enum { MaxBody = 4 * 1024 * 1024, MaxFolder = 4096, MaxCredential = 128, SessionEndMs = 1200,
       ObservationMs = 2500, PlanStopMs = 55000, PermissionMs = 86399500 };

/* The frame's first four bytes: "CWH" and the frame's version. The relay
   writes them back once it has read the frame, before it runs the hook
   (src/main/factory/hook-relay.ts's HOOK_FRAME_MARKER). */
static const uint8_t FrameMarker[4] = { 'C', 'W', 'H', 3 };

/* The hook's harness, the frame's first field after the marker
   (src/main/factory/hook-relay.ts's FRAME_HARNESSES). */
typedef enum { ClaudeHook = 1, CodexHook = 2 } Harness;

/* What the client reads whole: a hook's input or its answer. */
typedef struct { uint8_t bytes[MaxBody]; size_t length; } Body;

/* A string of the hook's JSON as UTF-8. `length` counts all of it, and
   `text` keeps its start, which is longer than any name the client looks
   for. `found` is false for a field that is missing or no string. */
typedef struct { bool found; size_t length; char text[32]; } Field;

/* The two fields the client reads of a hook's input. */
typedef struct { Field event; Field tool; } HookNames;

/* Each system's own. */

/* Whether the process on the other end of `fd` runs as this account. */
static bool same_user_peer(int fd);

/* An fd that polls ready with OutputWatchEvents when stdout changes, or -1.
   The caller closes it. Stdout is a pipe or a socket. */
static int watch_output(void);

/* Whether stdout's reader is gone, once watch_output()'s fd polls ready. */
static bool output_gone(int watch);

/* Whether the bytes are one JSON object, with its hook_event_name and
   tool_name in `names`. */
static bool read_hook_json(const uint8_t *bytes, size_t length, HookNames *names);

static bool field_is(const Field *field, const char *name) {
    size_t length = strlen(name);
    return field->found && field->length == length && length <= sizeof(field->text)
        && memcmp(field->text, name, length) == 0;
}

static int64_t now_ms(clockid_t clock) {
    struct timespec time;
    clock_gettime(clock, &time);
    return (int64_t)time.tv_sec * 1000 + time.tv_nsec / 1000000;
}

static bool nonblocking(int fd) {
    int flags = fcntl(fd, F_GETFL);
    return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

static bool ready(int fd, short events, int64_t deadline, int output_watch) {
    struct pollfd fds[] = { { .fd = fd, .events = events }, { .fd = output_watch, .events = OutputWatchEvents } };
    for (;;) {
        int64_t left = deadline - now_ms(CLOCK_MONOTONIC);
        if (left <= 0) return false;
        int result = poll(fds, output_watch < 0 ? 1 : 2, (int)left);
        if (result < 0 && errno == EINTR) continue;
        if (result <= 0 || (fds[0].revents & POLLNVAL)) return false;
        if (fds[1].revents && output_gone(output_watch)) return false;
        // On a hangup, read any buffered bytes and then the EOF.
        if (fds[0].revents & (events | POLLHUP | POLLERR)) return true;
    }
}

static bool private_peer(int fd, const char *path) {
    if (!same_user_peer(fd)) return false;
    uid_t uid = geteuid();

    char parent[sizeof(((struct sockaddr_un *)0)->sun_path)];
    size_t length = strlen(path);
    if (length >= sizeof(parent)) return false;
    memcpy(parent, path, length + 1);
    char *slash = strrchr(parent, '/');
    if (!slash || slash == parent) return false;
    *slash = '\0';

    struct stat dir, socket_entry;
    return lstat(parent, &dir) == 0 && S_ISDIR(dir.st_mode) && dir.st_uid == uid
        && (dir.st_mode & 077) == 0 && lstat(path, &socket_entry) == 0
        && S_ISSOCK(socket_entry.st_mode) && socket_entry.st_uid == uid;
}

static int connect_relay(const char *path, int64_t deadline, bool *unavailable) {
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    size_t length = strlen(path);
    if (path[0] != '/' || length >= sizeof(address.sun_path)) return -1;
    memcpy(address.sun_path, path, length + 1);
    socklen_t size = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + length + 1);
#ifdef __APPLE__
    address.sun_len = (unsigned char)size;
#endif

    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    if (nonblocking(fd)) {
        int error = 0;
        if (connect(fd, (const struct sockaddr *)&address, size) < 0) {
            error = errno;
            if (error == EINPROGRESS && ready(fd, POLLOUT, deadline, -1)) {
                socklen_t error_size = sizeof(error);
                if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &error_size) < 0) error = errno;
            }
        }
        if (!error && private_peer(fd, path)) return fd;
        // Only these outcomes establish that no listener accepted this connection.
        *unavailable = error == ENOENT || error == ECONNREFUSED || error == ConnectQueueFull;
    }
    close(fd);
    return -1;
}

/* Reads `fd` to its end into `body`, up to MaxBody, and gives false past it.
   With `drain`, it reads the rest to the end first and keeps none of it:
   Codex writes a hook's whole input to its stdin and fails the hook when
   that write meets a closed pipe. */
static bool read_bounded(int fd, int64_t deadline, int output_watch, bool drain, Body *body) {
    body->length = 0;
    bool over = false;
    uint8_t bytes[16384];
    while (ready(fd, POLLIN, deadline, output_watch)) {
        ssize_t size = read(fd, bytes, sizeof(bytes));
        if (size == 0) return !over;
        if (size < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
            break;
        }
        if (over || body->length + (size_t)size > MaxBody) {
            if (!drain) break;
            over = true;
            continue;
        }
        memcpy(body->bytes + body->length, bytes, (size_t)size);
        body->length += (size_t)size;
    }
    return false;
}

static bool read_answer(int fd, int64_t deadline, bool permission, Body *answer) {
    if (!permission) return read_bounded(fd, deadline, -1, false, answer);
    struct stat output;
    if (fstat(STDOUT_FILENO, &output) < 0) return false;
    if (!S_ISFIFO(output.st_mode) && !S_ISSOCK(output.st_mode)) return read_bounded(fd, deadline, -1, false, answer);

    int watch = watch_output();
    if (watch < 0) return false;
    bool whole = read_bounded(fd, deadline, watch, false, answer);
    close(watch);
    return whole;
}

static bool write_all(int fd, const void *buffer, size_t length, int64_t deadline) {
    const uint8_t *bytes = buffer;
    while (length > 0 && ready(fd, POLLOUT, deadline, -1)) {
        ssize_t size = write(fd, bytes, length);
        if (size <= 0) {
            if (size < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
            return false;
        }
        bytes += size;
        length -= (size_t)size;
    }
    return length == 0;
}

/* Whether the relay read the frame: it writes the frame's marker back before
   anything else. A close, a reset or other bytes first mean it ran nothing. */
typedef enum { Accepted, Refused, NoAnswer } Acceptance;

static Acceptance relay_acceptance(int fd, int64_t deadline) {
    uint8_t got[sizeof(FrameMarker)];
    size_t have = 0;
    while (have < sizeof(got)) {
        if (!ready(fd, POLLIN, deadline, -1)) return NoAnswer;
        ssize_t size = read(fd, got + have, sizeof(got) - have);
        if (size < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
        if (size <= 0) return Refused;
        have += (size_t)size;
    }
    return memcmp(got, FrameMarker, sizeof(got)) == 0 ? Accepted : Refused;
}

static int64_t answer_ms(Harness harness, const HookNames *names) {
    if (harness == ClaudeHook && field_is(&names->event, "PermissionRequest")) return PermissionMs;
    if (field_is(&names->event, "SessionEnd")) return SessionEndMs;
    if (harness == ClaudeHook && field_is(&names->event, "PostToolUse") && field_is(&names->tool, "ExitPlanMode")) return PlanStopMs;
    return ObservationMs;
}

/* Sends the hook's frame on `fd` and prints what the hook may print: a
   Claude PreToolUse ask, PermissionRequest decision, PostToolUse answer
   or Codex SessionStart context (src/main/factory/cowork-hook.ts).
   `key` is a Claude hook's session folder or a Codex hook's credential, and
   `names` the event and tool the hook names, which set the wait (answer_ms).
   `wall_start` goes in the frame, so the relay stamps the hook with this
   client's start rather than its own accept. Returns true when the relay
   closed without reading the frame, so the caller runs the hook cold. */
static bool forward_hook(int fd, Harness harness, const char *key, const Body *body, const HookNames *names,
                         int64_t started, int64_t wall_start) {
    static Body answer;
    bool permission = harness == ClaudeHook && field_is(&names->event, "PermissionRequest");
    int64_t deadline = started + answer_ms(harness, names);

    size_t key_size = strlen(key);
    uint64_t wall = wall_start > 0 ? (uint64_t)wall_start : 0;
    uint32_t fields[] = {
        htonl((uint32_t)harness), htonl((uint32_t)key_size), htonl((uint32_t)body->length),
        htonl((uint32_t)(wall >> 32)), htonl((uint32_t)(wall & 0xffffffffu)),
    };
    // A relay that closes while the frame goes out read none of it.
    if (!write_all(fd, FrameMarker, sizeof(FrameMarker), deadline)
        || !write_all(fd, fields, sizeof(fields), deadline)
        || !write_all(fd, key, key_size, deadline)
        || !write_all(fd, body->bytes, body->length, deadline)) {
        return now_ms(CLOCK_MONOTONIC) < deadline;
    }
    Acceptance acceptance = relay_acceptance(fd, deadline);
    if (acceptance == Refused) return true;
    if (acceptance == NoAnswer) return false;

    // Keep the write side open until the answer arrives: closing it signals
    // cancellation to Electron. EOF from the worker completes the response.
    bool whole = read_answer(fd, deadline, permission, &answer);
    bool prints = harness == ClaudeHook
        ? permission || field_is(&names->event, "PreToolUse") || field_is(&names->event, "PostToolUse")
        : field_is(&names->event, "SessionStart");
    HookNames unused;
    if (whole && prints && read_hook_json(answer.bytes, answer.length, &unused) && nonblocking(STDOUT_FILENO)) {
        write_all(STDOUT_FILENO, answer.bytes, answer.length, deadline);
    }
    return false;
}

/* A Codex hook's credential from fd 3, where cowork-hook's shim pipes it, in
   the form the hook's run takes (cowork-hook.ts's CODEX_HOOK_CREDENTIAL): 1
   to MaxCredential letters, digits, `-` or `_`. It reads fd 3 to its end and
   closes it, and gives false for a credential of another form or none. */
static bool read_credential(char credential[MaxCredential + 2], int64_t deadline) {
    size_t have = 0;
    bool read_all = nonblocking(3);
    while (read_all) {
        if (!ready(3, POLLIN, deadline, -1)) {
            read_all = false;
            break;
        }
        ssize_t size = read(3, credential + have, MaxCredential + 1 - have);
        if (size < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
        if (size <= 0) {
            read_all = size == 0;
            break;
        }
        have += (size_t)size;
        if (have > MaxCredential) read_all = false;
    }
    close(3);
    credential[have] = '\0';
    if (!read_all || have == 0) return false;
    for (size_t i = 0; i < have; i++) {
        char c = credential[i];
        if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) {
            return false;
        }
    }
    return true;
}

/* Runs the hook in the checkout's one-shot Electron in place of this client,
   with the same deadline origin. `body` is the hook's stdin when this client
   already read it: a child the exec orphans writes it to a pipe that becomes
   the new stdin, so a body past the pipe's buffer can't block the exec. A
   Codex hook's `credential` goes to the new fd 3 on a pipe of its own, as
   the shim hands it, so it never becomes an argument or a variable. */
static void run_cold(char **argv, int64_t wall_start, const Body *body, const char *credential) {
    char stamp[64];
    snprintf(stamp, sizeof(stamp), "COWORK_HOOK_START_MS=%lld", (long long)wall_start);
    char *env[] = { stamp, NULL, NULL };
    char home[sizeof("HOME=") + PATH_MAX];
    if (argv[3][0] == '/') {
        env[1] = "ELECTRON_RUN_AS_NODE=1";
    } else {
        // The shim supplies the installing desktop's home, including when
        // a relay disconnects before consuming a hook.
        const char *value = getenv("HOME");
        if (!value || value[0] != '/' || strlen(value) >= PATH_MAX) return;
        snprintf(home, sizeof(home), "HOME=%s", value);
        env[1] = home;
    }
    if (body) {
        const uint8_t *bytes = body->bytes;
        size_t length = body->length;
        int ends[2];
        if (pipe(ends) < 0) return;
        pid_t child = fork();
        if (child == 0) {
            // A second fork leaves the writer to the system's first process,
            // so the exec'd Electron never holds it as an unreaped child.
            if (fork() != 0) _exit(0);
            close(ends[0]);
            while (length > 0) {
                ssize_t size = write(ends[1], bytes, length);
                if (size < 0 && errno == EINTR) continue;
                if (size <= 0) _exit(1);
                bytes += size;
                length -= (size_t)size;
            }
            _exit(0);
        }
        close(ends[1]);
        int status;
        if (child < 0 || waitpid(child, &status, 0) != child || dup2(ends[0], STDIN_FILENO) < 0) {
            close(ends[0]);
            return;
        }
        close(ends[0]);
        // The pipe's read end must block like the stdin Claude Code gave.
        int flags = fcntl(STDIN_FILENO, F_GETFL);
        if (flags < 0 || fcntl(STDIN_FILENO, F_SETFL, flags & ~O_NONBLOCK) < 0) return;
    }
    if (credential) {
        // At most MaxCredential bytes, which an empty pipe takes in one write.
        int ends[2];
        if (pipe(ends) < 0) return;
        size_t length = strlen(credential);
        ssize_t size;
        do size = write(ends[1], credential, length); while (size < 0 && errno == EINTR);
        close(ends[1]);
        if (size != (ssize_t)length || (ends[0] != 3 && dup2(ends[0], 3) < 0)) {
            close(ends[0]);
            return;
        }
        if (ends[0] != 3) close(ends[0]);
    }
    execve(argv[2], &argv[2], env);
}

/* A Codex hook. Its input is read to its end before anything else, so
   Codex's write of it never meets a closed pipe, however the hook ends. */
static int run_codex(char **argv, Body *body, int64_t started, int64_t wall_start) {
    char credential[MaxCredential + 2];
    HookNames names;
    bool valid = read_credential(credential, started + SessionEndMs);
    bool named = nonblocking(STDIN_FILENO) && read_bounded(STDIN_FILENO, started + SessionEndMs, -1, true, body)
        && read_hook_json(body->bytes, body->length, &names) && names.event.found;
    if (!valid || !named) return 0;
    bool unavailable = false;
    int fd = connect_relay(argv[1], started + SessionEndMs, &unavailable);
    if (fd < 0) {
        if (unavailable) run_cold(argv, wall_start, body, credential);
        return 0;
    }
    signal(SIGPIPE, SIG_IGN);
    bool refused = forward_hook(fd, CodexHook, credential, body, &names, started, wall_start);
    close(fd);
    if (refused) run_cold(argv, wall_start, body, credential);
    return 0;
}

static int run_client(int argc, char **argv) {
    static Body body;
    if (argc == 2 && strcmp(argv[1], "--check-peer") == 0) {
        // Older clients silently exit 0 for unknown commands, and clients
        // built before this answer exit 42 whatever frame they write.
        // Only 42 plus this client's frame version positively authenticates
        // Electron's accepted socket and names the frame the client writes
        // (src/main/factory/hook-relay.ts's CHECK_PEER_ANSWER).
        return same_user_peer(STDIN_FILENO) ? 42 + FrameMarker[3] : 1;
    }
    int64_t started = now_ms(CLOCK_MONOTONIC);
    int64_t wall_start = now_ms(CLOCK_REALTIME);
    // argv: the relay's socket, then the cold command: Electron and the
    // helper, or the packaged app, its hook switch and ColdSwitches more.
    // Last come `claude` and the session folder, or `codex` and the
    // account's factory folder. The app checks its own switches
    // (src/shared/factory-launch-checks.ts's packagedHookArgs).
    if (argc < 6 || argv[2][0] != '/') return 0;
    bool packaged = strcmp(argv[3], "--cowork-factory-hook") == 0;
    if (!packaged && argv[3][0] != '/') return 0;
    if (argc != (packaged ? 6 + ColdSwitches : 6)) return 0;
    const char *harness = argv[argc - 2];
    const char *folder = argv[argc - 1];
    if (folder[0] != '/' || strlen(folder) > MaxFolder) return 0;
    if (strcmp(harness, "codex") == 0) return run_codex(argv, &body, started, wall_start);
    if (strcmp(harness, "claude")) return 0;

    bool unavailable = false;
    int fd = connect_relay(argv[1], started + SessionEndMs, &unavailable);
    if (fd < 0) {
        // Stdin has not been consumed. Hand its original descriptor and
        // the same deadline origin to the checkout's one-shot Electron.
        if (unavailable) run_cold(argv, wall_start, NULL, NULL);
        return 0;
    }
    signal(SIGPIPE, SIG_IGN);
    HookNames names;
    bool named = nonblocking(STDIN_FILENO) && read_bounded(STDIN_FILENO, started + SessionEndMs, -1, false, &body)
        && read_hook_json(body.bytes, body.length, &names) && names.event.found;
    bool refused = named && forward_hook(fd, ClaudeHook, folder, &body, &names, started, wall_start);
    close(fd);
    if (refused) run_cold(argv, wall_start, &body, NULL);
    return 0;
}
