# Cowork mobile UI assessment

December 11, 2026. Walkthrough on the signed-in iPhone 17 Pro Max simulator, iOS 26.2. The installed build provided the baseline. Code changes are in a separate checkout based on staging commit `db7101ab`. The Cowork_Pixel Android 35 profile is installed, but the emulator could not start in this session. Android observations below come from project tickets and shared code.

| Surface | Observation | Change or next acceptance check |
| --- | --- | --- |
| Home and conversation | The compose box visibly widens after entering a conversation. A conversation repeats its truncated title in the app bar and breadcrumb. | Verify the existing gutter fix at 360, 390 and 430 CSS pixels. Prototype a single conversation title with a project back affordance. Returning should restore the originating list position. |
| Drawer and recents | Artifacts expands to one more row that repeats the destination and count. With zero artifacts the drawer had no route into the gallery. Recent chat rows are smaller than neighboring navigation rows. | Implemented one-tap access at both counts and 44px minimum heights for recent chats and See all. |
| Artifacts | The title appears twice. Desktop search occupies part of a row, shows ⌘K and is separated from the cards by generous whitespace. Loaded grouped cards sit further in than loading placeholders and truncate names early. | Implemented full-width phone search, hidden shortcut hint, tighter collection header spacing and a single outer gutter for grouped cards. Next, test a single accessible title and two-line card names with long real titles. |
| Projects | Detail repeats the project name in the bar, breadcrumb and composer area. The expanded Context section precedes the task list even when it has no files. | Prototype a compact Context summary showing file count. Keep Add files discoverable and put the first task on screen earlier. |
| Scheduled | Individual schedules are reachable from the drawer. Detail uses a generic Scheduled bar above the Scheduled Tasks breadcrumb. | Preserve the all-schedules entry for empty accounts. Test a titled detail bar with Back, including entry from a notification. |
| Connect | The voice button visibly covers part of a connection card’s Disconnect action at one scroll position. Connection identifiers occupy multiple lines. | Resolve Voice placement across browse and compose routes. Keep account identity readable and move infrequent actions into the connection action menu. |
| Settings | Grouped rows and back navigation worked. The language selector consumed more than half the header on the large iPhone. | Test a Language row inside Settings with larger type and a longer translated language name. |
| Launch and sign-in | Android QA reported a wrapped welcome title against the left edge. The shared welcome component centers the flex item but previously supplied no side inset or multiline text alignment. | Implemented centered multiline text and safe horizontal padding. Verify cold launch before and after session restoration on Android. |

## Delivery order

1. Verify the existing Android fixes together. Start a conversation, send a follow-up while a turn is active, then press the keyboard action repeatedly. Require one queued copy of each intentional message, a cleared composer after acceptance, and continuous processing feedback. Compare compose widths and inspect Home’s create menu in the same session. [Home width #1784](https://github.com/mindsdb/cowork/pull/1784) · [processing #1785](https://github.com/mindsdb/cowork/pull/1785) · [keyboard send #1786](https://github.com/mindsdb/cowork/pull/1786) · [Home menu #1783](https://github.com/mindsdb/cowork/pull/1783)
2. Verify the drawer, collection and launch changes from this branch on both platforms. Open empty and populated libraries, scroll grouped results, focus search, rotate and dismiss the keyboard. Confirm desktop shortcut visibility and normal desktop gutters. [Welcome alignment ENG-5400](https://linear.app/mindsdb/issue/ENG-5400)
3. Resolve voice placement before redesigning global navigation. Check idle and focused composers, open keyboards, calls in progress and scrolled lists. A stable toolbar location on browse screens is a candidate. Preserve direct access to an active call and confirm Voice, Send and row actions remain independently tappable. [Voice overlap ENG-5264](https://linear.app/mindsdb/issue/ENG-5264) · [iPhone reply keyboard ENG-4497](https://linear.app/mindsdb/issue/ENG-4497)
4. Pilot a responsive action sheet on artifact Filter or Sort. Evaluate PWA UI’s ResponsiveDialog and BottomSheet against the current dialog primitives. Require an accessible title, focus return, a reachable close action, Android Back and preserved filters after dismissal. Expand to other menus after the pilot. Keep the existing Capacitor shell and keyboard handling for the pilot. [PWA UI](https://pwaui.com/)
5. Run a release walkthrough on a small iPhone and Pixel with a soft keyboard, large text and a screen reader. Cover sign-in and restoration, push to conversation/artifact and Back, account deletion entry, empty Scheduled Tasks, and an outdated WebView. Check both success and recovery states. [Device QA ENG-4116](https://linear.app/mindsdb/issue/ENG-4116)

## Related mobile project coverage

| User journey | Linear coverage |
| --- | --- |
| Google sign-in and returning users | ENG-5194 and ENG-5263 for provider access, ENG-4112 for session retention, ENG-4113 for Android process death during sign-in |
| Notifications and deep links | ENG-4576 for task completion, ENG-4578 for shared artifacts |
| Empty, account and recovery screens | ENG-4577 for the empty schedule list, ENG-4108 for the delete-account entry, ENG-4107 for mobile billing visibility, ENG-4458 for WebView recovery |
| Cross-device content expectations | ENG-5196 tracks desktop resource availability. Keep this product decision separate from adjustments to list layout. |

[Mobile App project](https://linear.app/mindsdb/project/mobile-app-ef58ad72ba56)
