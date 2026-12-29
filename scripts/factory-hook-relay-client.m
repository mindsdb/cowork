// The macOS build of the hook relay's native client. The client itself is in
// factory-hook-relay-client.h.
#import <Foundation/Foundation.h>
#include <errno.h>
#include <poll.h>
#include <sys/event.h>

enum { OutputWatchEvents = POLLIN, ConnectQueueFull = ECONNREFUSED, ColdSwitches = 0 };

#include "factory-hook-relay-client.h"

static bool same_user_peer(int fd) {
    uid_t uid;
    gid_t gid;
    return getpeereid(fd, &uid, &gid) == 0 && uid == geteuid();
}

/* macOS poll with no requested events misses a pipe reader's close.
   EV_CLEAR reports initial writability once, then sleeps until a change. */
static int watch_output(void) {
    int watch = kqueue();
    if (watch < 0) return -1;
    struct kevent change;
    EV_SET(&change, STDOUT_FILENO, EVFILT_WRITE, EV_ADD | EV_CLEAR, 0, 0, NULL);
    if (kevent(watch, &change, 1, NULL, 0, NULL) == 0) return watch;
    close(watch);
    return -1;
}

static bool output_gone(int watch) {
    struct kevent change;
    const struct timespec immediate = {0};
    int count;
    do count = kevent(watch, NULL, 0, &change, 1, &immediate); while (count < 0 && errno == EINTR);
    return count != 1 || (change.flags & (EV_EOF | EV_ERROR));
}

static Field string_field(NSDictionary *input, NSString *key) {
    Field field = {0};
    id value = input[key];
    if (![value isKindOfClass:NSString.class]) return field;
    NSData *utf8 = [value dataUsingEncoding:NSUTF8StringEncoding];
    field.found = true;
    field.length = utf8.length;
    [utf8 getBytes:field.text length:sizeof(field.text)];
    return field;
}

static bool read_hook_json(const uint8_t *bytes, size_t length, HookNames *names) {
    if (!length) return false;
    NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:length freeWhenDone:NO];
    id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![object isKindOfClass:NSDictionary.class]) return false;
    names->event = string_field(object, @"hook_event_name");
    names->tool = string_field(object, @"tool_name");
    return true;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        return run_client(argc, argv);
    }
}
