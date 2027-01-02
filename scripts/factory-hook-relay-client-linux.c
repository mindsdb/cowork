// The Linux build of the hook relay's native client. The client itself is in
// factory-hook-relay-client.h. It needs only the C library, so a preview
// links it statically and it runs on any distribution.
#define _GNU_SOURCE // struct ucred
#include <errno.h>
#include <poll.h>

/* ColdSwitches counts src/shared/factory-launch-checks.ts's
   LINUX_HOOK_SWITCHES. */
enum { OutputWatchEvents = 0, ConnectQueueFull = EAGAIN, ColdSwitches = 4 };

#include "factory-hook-relay-client.h"

static bool same_user_peer(int fd) {
    struct ucred peer;
    socklen_t size = sizeof(peer);
    return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &size) == 0 && peer.uid == geteuid();
}

/* Linux poll with no requested events still reports a pipe whose reader
   closed as POLLERR, and a socket whose peer closed as POLLHUP. */
static int watch_output(void) {
    return dup(STDOUT_FILENO);
}

static bool output_gone(int watch) {
    (void)watch;
    return true;
}

/* A strict JSON reader for the hook's input, which an agent can shape. It
   takes what JSON.parse takes, but for bytes that are no UTF-8 and for a
   nesting past MaxDepth, where the macOS client's NSJSONSerialization stops
   too. It allocates nothing and never reads at or past `end`. */
enum { MaxDepth = 513 };

typedef struct { const uint8_t *at; const uint8_t *end; int depth; } Json;

static void skip_space(Json *json) {
    while (json->at < json->end && (*json->at == ' ' || *json->at == '\t' || *json->at == '\n' || *json->at == '\r')) json->at++;
}

static bool take(Json *json, char byte) {
    if (json->at == json->end || *json->at != (uint8_t)byte) return false;
    json->at++;
    return true;
}

static bool take_word(Json *json, const char *word) {
    while (*word) {
        if (!take(json, *word++)) return false;
    }
    return true;
}

static bool take_digits(Json *json) {
    const uint8_t *first = json->at;
    while (json->at < json->end && *json->at >= '0' && *json->at <= '9') json->at++;
    return json->at > first;
}

static bool read_number(Json *json) {
    take(json, '-');
    // A number that starts with 0 has no other digit before its point.
    if (!take(json, '0') && !take_digits(json)) return false;
    if (take(json, '.') && !take_digits(json)) return false;
    if (take(json, 'e') || take(json, 'E')) {
        if (!take(json, '+')) take(json, '-');
        return take_digits(json);
    }
    return true;
}

static void add_byte(Field *field, uint32_t byte) {
    if (field->length < sizeof(field->text)) field->text[field->length] = (char)byte;
    field->length++;
}

static void add_code(Field *field, uint32_t code) {
    if (code < 0x80) {
        add_byte(field, code);
        return;
    }
    if (code < 0x800) {
        add_byte(field, 0xc0 | code >> 6);
    } else {
        if (code < 0x10000) {
            add_byte(field, 0xe0 | code >> 12);
        } else {
            add_byte(field, 0xf0 | code >> 18);
            add_byte(field, 0x80 | (code >> 12 & 0x3f));
        }
        add_byte(field, 0x80 | (code >> 6 & 0x3f));
    }
    add_byte(field, 0x80 | (code & 0x3f));
}

/* One character past ASCII, as the shortest UTF-8 for it and no surrogate. */
static bool read_utf8(Json *json, Field *field) {
    uint32_t code = *json->at;
    uint32_t least;
    int more;
    if ((code & 0xe0) == 0xc0) { more = 1; code &= 0x1f; least = 0x80; }
    else if ((code & 0xf0) == 0xe0) { more = 2; code &= 0x0f; least = 0x800; }
    else if ((code & 0xf8) == 0xf0) { more = 3; code &= 0x07; least = 0x10000; }
    else return false;
    json->at++;
    for (; more > 0; more--) {
        if (json->at == json->end || (*json->at & 0xc0) != 0x80) return false;
        code = code << 6 | (*json->at++ & 0x3f);
    }
    if (code < least || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return false;
    add_code(field, code);
    return true;
}

static bool read_hex4(Json *json, uint32_t *unit) {
    *unit = 0;
    for (int i = 0; i < 4; i++) {
        if (json->at == json->end) return false;
        uint8_t c = *json->at++;
        uint32_t digit;
        if (c >= '0' && c <= '9') digit = c - '0';
        else if (c >= 'a' && c <= 'f') digit = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') digit = c - 'A' + 10;
        else return false;
        *unit = *unit << 4 | digit;
    }
    return true;
}

/* What follows a backslash. JSON.stringify writes half a surrogate pair as
   its own \u escape, so one is valid here, and it matches no name. */
static bool read_escape(Json *json, Field *field) {
    if (json->at == json->end) return false;
    switch (*json->at++) {
        case '"': add_byte(field, '"'); return true;
        case '\\': add_byte(field, '\\'); return true;
        case '/': add_byte(field, '/'); return true;
        case 'b': add_byte(field, '\b'); return true;
        case 'f': add_byte(field, '\f'); return true;
        case 'n': add_byte(field, '\n'); return true;
        case 'r': add_byte(field, '\r'); return true;
        case 't': add_byte(field, '\t'); return true;
        case 'u': break;
        default: return false;
    }
    uint32_t code;
    if (!read_hex4(json, &code)) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
        Json next = *json;
        uint32_t low;
        if (take(&next, '\\') && take(&next, 'u') && read_hex4(&next, &low) && low >= 0xdc00 && low <= 0xdfff) {
            code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
            *json = next;
        }
    }
    add_code(field, code);
    return true;
}

static bool read_string(Json *json, Field *field) {
    *field = (Field){0};
    if (!take(json, '"')) return false;
    while (json->at < json->end) {
        uint8_t c = *json->at;
        if (c == '"') {
            json->at++;
            field->found = true;
            return true;
        }
        if (c < 0x20) return false;
        if (c >= 0x80) {
            if (!read_utf8(json, field)) return false;
            continue;
        }
        json->at++;
        if (c != '\\') add_byte(field, c);
        else if (!read_escape(json, field)) return false;
    }
    return false;
}

static bool read_object(Json *json, HookNames *names);
static bool read_array(Json *json);

/* One value, with its text in `field` when it is a string. */
static bool read_value(Json *json, Field *field) {
    *field = (Field){0};
    skip_space(json);
    if (json->at == json->end) return false;
    switch (*json->at) {
        case '{': return read_object(json, NULL);
        case '[': return read_array(json);
        case '"': return read_string(json, field);
        case 't': return take_word(json, "true");
        case 'f': return take_word(json, "false");
        case 'n': return take_word(json, "null");
        default: return read_number(json);
    }
}

static bool read_array(Json *json) {
    if (!take(json, '[') || ++json->depth > MaxDepth) return false;
    skip_space(json);
    if (!take(json, ']')) {
        do {
            Field value;
            if (!read_value(json, &value)) return false;
            skip_space(json);
        } while (take(json, ','));
        if (!take(json, ']')) return false;
    }
    json->depth--;
    return true;
}

/* An object, with its two hook fields in `names` unless that is NULL. As in
   the macOS client, the first of two fields with one name counts. */
static bool read_object(Json *json, HookNames *names) {
    bool event_seen = false;
    bool tool_seen = false;
    if (!take(json, '{') || ++json->depth > MaxDepth) return false;
    skip_space(json);
    if (!take(json, '}')) {
        do {
            Field key;
            Field value;
            skip_space(json);
            if (!read_string(json, &key)) return false;
            skip_space(json);
            if (!take(json, ':') || !read_value(json, &value)) return false;
            if (names && !event_seen && field_is(&key, "hook_event_name")) {
                names->event = value;
                event_seen = true;
            }
            if (names && !tool_seen && field_is(&key, "tool_name")) {
                names->tool = value;
                tool_seen = true;
            }
            skip_space(json);
        } while (take(json, ','));
        if (!take(json, '}')) return false;
    }
    json->depth--;
    return true;
}

static bool read_hook_json(const uint8_t *bytes, size_t length, HookNames *names) {
    Json json = { .at = bytes, .end = bytes + length, .depth = 0 };
    *names = (HookNames){0};
    skip_space(&json);
    if (!read_object(&json, names)) return false;
    skip_space(&json);
    return json.at == json.end;
}

int main(int argc, char **argv) {
    return run_client(argc, argv);
}
