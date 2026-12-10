// The checkout's Electron process owns hook credentials and the sidecar connection.
// This macOS client passes one hook to that process on its account-private socket.
#import <Foundation/Foundation.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/event.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { MaxBody = 4 * 1024 * 1024, MaxFolder = 4096, SessionEndMs = 1200,
       ObservationMs = 2500, PermissionMs = 86399500 };

/* The frame's first four bytes: "CWH" and the frame's version, 1. The relay
   writes them back once it has read the frame, before it runs the hook
   (src/main/factory/hook-relay.ts's HOOK_FRAME_MARKER). */
static const uint8_t FrameMarker[4] = { 'C', 'W', 'H', 1 };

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
    struct pollfd fds[] = { { .fd = fd, .events = events }, { .fd = output_watch, .events = POLLIN } };
    for (;;) {
        int64_t left = deadline - now_ms(CLOCK_MONOTONIC);
        if (left <= 0) return false;
        int result = poll(fds, output_watch < 0 ? 1 : 2, (int)left);
        if (result < 0 && errno == EINTR) continue;
        if (result <= 0 || (fds[0].revents & POLLNVAL)) return false;
        if (fds[1].revents) {
            struct kevent change;
            const struct timespec immediate = {0};
            int count = kevent(output_watch, NULL, 0, &change, 1, &immediate);
            if (count < 0 && errno == EINTR) continue;
            if (count != 1 || (change.flags & (EV_EOF | EV_ERROR))) return false;
        }
        // On a hangup, read any buffered bytes and then the EOF.
        if (fds[0].revents & (events | POLLHUP | POLLERR)) return true;
    }
}

static bool same_user_peer(int fd) {
    uid_t uid;
    gid_t gid;
    return getpeereid(fd, &uid, &gid) == 0 && uid == geteuid();
}

static bool private_peer(int fd, const char *path) {
    if (!same_user_peer(fd)) return false;
    uid_t uid = geteuid();

    char parent[sizeof(((struct sockaddr_un *)0)->sun_path)];
    strlcpy(parent, path, sizeof(parent));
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
    address.sun_len = (unsigned char)(offsetof(struct sockaddr_un, sun_path) + length + 1);

    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    if (nonblocking(fd)) {
        int error = 0;
        if (connect(fd, (const struct sockaddr *)&address, address.sun_len) < 0) {
            error = errno;
            if (error == EINPROGRESS && ready(fd, POLLOUT, deadline, -1)) {
                socklen_t size = sizeof(error);
                if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) < 0) error = errno;
            }
        }
        if (!error && private_peer(fd, path)) return fd;
        // Only these outcomes establish that no listener accepted this connection.
        *unavailable = error == ENOENT || error == ECONNREFUSED;
    }
    close(fd);
    return -1;
}

static NSData *read_bounded(int fd, int64_t deadline, int output_watch) {
    NSMutableData *data = [NSMutableData data];
    uint8_t bytes[16384];
    while (ready(fd, POLLIN, deadline, output_watch)) {
        ssize_t size = read(fd, bytes, sizeof(bytes));
        if (size == 0) return data;
        if (size < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
            break;
        }
        if (data.length + (size_t)size > MaxBody) break;
        [data appendBytes:bytes length:(size_t)size];
    }
    return nil;
}

static NSData *read_answer(int fd, int64_t deadline, bool permission) {
    if (!permission) return read_bounded(fd, deadline, -1);
    struct stat output;
    if (fstat(STDOUT_FILENO, &output) < 0) return nil;
    if (!S_ISFIFO(output.st_mode) && !S_ISSOCK(output.st_mode)) return read_bounded(fd, deadline, -1);

    // macOS poll with no requested events misses a pipe reader's close.
    // EV_CLEAR reports initial writability once, then sleeps until a change.
    int watch = kqueue();
    if (watch < 0) return nil;
    struct kevent change;
    EV_SET(&change, STDOUT_FILENO, EVFILT_WRITE, EV_ADD | EV_CLEAR, 0, 0, NULL);
    NSData *answer = nil;
    if (kevent(watch, &change, 1, NULL, 0, NULL) == 0) answer = read_bounded(fd, deadline, watch);
    close(watch);
    return answer;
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

static NSDictionary *json_object(NSData *data) {
    if (!data.length) return nil;
    id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    return [object isKindOfClass:NSDictionary.class] ? object : nil;
}

/* `wall_start` goes in the frame, so the relay stamps the hook with this
   client's start rather than its own accept. Returns the hook's body when the
   relay closed without reading the frame, so the caller runs it cold, and nil
   otherwise. */
static NSData *forward_hook(int fd, const char *folder, int64_t started, int64_t wall_start) {
    if (!nonblocking(STDIN_FILENO)) return nil;
    NSData *body = read_bounded(STDIN_FILENO, started + SessionEndMs, -1);
    id event = json_object(body)[@"hook_event_name"];
    if (![event isKindOfClass:NSString.class]) return nil;
    bool permission = [event isEqualToString:@"PermissionRequest"];
    int64_t deadline = started + (permission ? PermissionMs
        : [event isEqualToString:@"SessionEnd"] ? SessionEndMs : ObservationMs);

    size_t folder_size = strlen(folder);
    uint64_t wall = wall_start > 0 ? (uint64_t)wall_start : 0;
    uint32_t sizes[] = {
        htonl((uint32_t)folder_size), htonl((uint32_t)body.length),
        htonl((uint32_t)(wall >> 32)), htonl((uint32_t)(wall & 0xffffffffu)),
    };
    // A relay that closes while the frame goes out read none of it.
    if (!write_all(fd, FrameMarker, sizeof(FrameMarker), deadline)
        || !write_all(fd, sizes, sizeof(sizes), deadline)
        || !write_all(fd, folder, folder_size, deadline)
        || !write_all(fd, body.bytes, body.length, deadline)) {
        return now_ms(CLOCK_MONOTONIC) < deadline ? body : nil;
    }
    Acceptance acceptance = relay_acceptance(fd, deadline);
    if (acceptance == Refused) return body;
    if (acceptance == NoAnswer) return nil;

    // Keep the write side open until the answer arrives: closing it signals
    // cancellation to Electron. EOF from the worker completes the response.
    NSData *answer = read_answer(fd, deadline, permission);
    if (permission && json_object(answer) && nonblocking(STDOUT_FILENO)) {
        write_all(STDOUT_FILENO, answer.bytes, answer.length, deadline);
    }
    return nil;
}

/* Runs the hook in the checkout's one-shot Electron in place of this client,
   with the same deadline origin. `body` is the hook's stdin when this client
   already read it: a child the exec orphans writes it to a pipe that becomes
   the new stdin, so a body past the pipe's buffer can't block the exec. */
static void run_cold(char **argv, int64_t wall_start, NSData *body) {
    char stamp[64];
    snprintf(stamp, sizeof(stamp), "COWORK_HOOK_START_MS=%lld", (long long)wall_start);
    char *env[] = { "ELECTRON_RUN_AS_NODE=1", stamp, NULL };
    if (body) {
        const uint8_t *bytes = body.bytes;
        size_t length = body.length;
        int ends[2];
        if (pipe(ends) < 0) return;
        pid_t child = fork();
        if (child == 0) {
            // A second fork leaves the writer to launchd, so the exec'd
            // Electron never holds it as an unreaped child.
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
    execve(argv[2], &argv[2], env);
}

int main(int argc, char **argv) {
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
    if (argc != 6 || argv[2][0] != '/' || argv[3][0] != '/'
        || strcmp(argv[4], "claude") || argv[5][0] != '/' || strlen(argv[5]) > MaxFolder) return 0;

    bool unavailable = false;
    int fd = connect_relay(argv[1], started + SessionEndMs, &unavailable);
    if (fd < 0) {
        // Stdin has not been consumed. Hand its original descriptor and
        // the same deadline origin to the checkout's one-shot Electron.
        if (unavailable) run_cold(argv, wall_start, nil);
        return 0;
    }
    signal(SIGPIPE, SIG_IGN);
    @autoreleasepool {
        NSData *refused = forward_hook(fd, argv[5], started, wall_start);
        close(fd);
        if (refused) run_cold(argv, wall_start, refused);
    }
    return 0;
}
