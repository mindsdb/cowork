/* macOS ps doesn't expose a usable session ID on current releases. Snapshot
 * process states in one read, then match each PID to the hosted PTY session. */
#include <sys/types.h>
#include <sys/sysctl.h>
#include <sys/proc.h>
#include <unistd.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    char *end;
    long leader = strtol(argv[1], &end, 10);
    if (*end || leader <= 1 || leader > INT_MAX || getsid((pid_t)leader) != leader) return 1;

    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0};
    size_t size = 0;
    if (sysctl(mib, 4, NULL, &size, NULL, 0) || !size) return 1;
    size += size / 4;
    struct kinfo_proc *rows = malloc(size);
    if (!rows) return 1;
    if (sysctl(mib, 4, rows, &size, NULL, 0)) {
        free(rows);
        return 1;
    }

    int result = 0;
    for (size_t i = 0; i < size / sizeof(*rows); i++) {
        pid_t pid = rows[i].kp_proc.p_pid;
        if (pid <= 0) continue;
        pid_t session = getsid(pid);
        if (session == -1 && errno != ESRCH) {
            result = 1;
            break;
        }
        if (session == leader) {
            int state = rows[i].kp_proc.p_stat;
            printf("%d %d %c\n", pid, rows[i].kp_eproc.e_pgid, state == SSTOP ? 'T' : state == SZOMB ? 'Z' : 'R');
        }
    }
    free(rows);
    return result;
}
