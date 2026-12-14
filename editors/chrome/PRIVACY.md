# Rook DevTools privacy policy

[Русский](PRIVACY.ru.md)

Rook DevTools is a developer tools panel for Chrome and Firefox for profiling applications built with the Rook
development runtime. It uses the browser’s DevTools API to check whether the inspected tab
supports recording.

Recording starts when you choose **Record current page** or **Record reload**. The panel
reads runtime events and metadata for goroutines, channels, mutexes and shared memory.
When you select **Value previews** or **Exact values**, the recording can include
application data such as structure fields, array elements or channel messages.
Those values may contain personal or confidential information.

The active recording is held in the local browser session. Starting a new recording or
closing the DevTools session discards the panel’s active recording. The extension has no
telemetry, accounts or synchronization. It sends no recording data to the publisher,
analytics providers or other third parties.

**Export JSON** saves a local file on request. Values are omitted by default. You can
include them with **Include values in export**. You control where the file is stored,
whom you share it with and when you delete it.

This use of data is limited to the purposes described above, in accordance with the
[Chrome Web Store Limited Use policy](https://developer.chrome.com/docs/webstore/program-policies/policies).

For privacy questions, [contact the Rook maintainers](https://github.com/QWERN-9876r/RookLang/issues).
