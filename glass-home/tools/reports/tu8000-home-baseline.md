# TU8000 Home routing baseline

Captured read-only on 5 December 2026 from the Samsung UA75TU8000WXXY,
firmware T-NKLUABC-2743.0. Glass Home is registered as `GlassHome1.GlassHome`.

## Factory registry

| Key | Long press | Managed app | Request | Target | Arguments |
| --- | --- | --- | --- | --- | --- |
| `XF86Home` | blank | `com.samsung.tv.csfs` | `launch` | `package:com.samsung.tv.csfs` | `entry_point:smarthub_key` |
| `XF86Home` | `5300` | `org.tizen.remote-management` | `launch` | `package:org.tizen.remote-management` | blank |

Both managed apps have UI type `partial` and a blank source. Both key
override fields are blank. The short-press row has a blank condition.
The long-press row has condition `~with-package:org.tizen.remote-management`.
The inspected apps had no task-filter entries. No Glass Home or HomeKeyRu1
entry was present in the checked managed-app or Home-key records.

The separate first-screen value was `com.samsung.tv.csfs`.

No override was installed. To verify rollback for a future signed package,
compare these records after removing it, then confirm that the physical
short Home press opens Smart Hub from another app.
