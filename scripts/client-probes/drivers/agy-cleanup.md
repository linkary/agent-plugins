# agy state cleanup boundaries

The agy driver uses local, version-sensitive conversation metadata as evidence.
It keeps complete assembled context in memory only and emits marker-presence
summaries. This is not a public agy storage API.

## Normal completion and handled errors

The driver records the initial conversation IDs before launching agy. Its
`finally` cleanup removes only new conversations identified by the test's
workspace and emitted session ID, or by both the unique run marker and workspace
in newly created metadata. It removes exact IDs from the shared SQLite indexes
and exact protobuf map keys, preserving other sessions and references to them.
It does not restore an old copy of the user's conversation database.

Cache/settings JSONC is parsed with error reporting before any shared-state
cleanup starts. Invalid or partial JSONC aborts cleanup rather than being repaired
or partially interpreted. Valid unrelated entries and comments are retained.

Shared JSONC and protobuf files are published through an exclusively created
temporary file in the same directory. The complete replacement is written,
synced, and given the original mode. The original inode, mode, size, modification
time, and content are checked again before atomic rename. Symlinks and hard links
are refused. Each temporary path contains the unique run ID and is registered
with the runner's durable cleanup journal before creation.

These checks detect concurrent changes; they are not a filesystem
compare-and-swap. Do not run another agy session while cleaning the same state.
The SQLite transaction and separate atomic file replacements are not one
cross-file transaction. A conflict stops cleanup and preserves remaining
artifacts for inspection.

## Power loss and SIGKILL

The runner's journal can recover its fixture edits and registered atomic-write
temporary files. It **cannot currently reconstruct all agy-created sessions and
shared-index entries after power loss or SIGKILL**. The driver's set of session
IDs and initial state is held in memory, and agy can create a conversation before
the driver receives or records its `init` event. `finally` does not run after
SIGKILL or power loss.

Consequently, `--recover` must not be described as complete agy session recovery.
Such interruptions can leave test conversations, cache/index entries, or a
partially completed selective cleanup. Any follow-up repair must first stop the
test processes, then establish ownership from the exact workspace, unique run
marker, and conversation UUID. Unproven entries are preserved. Never remove all
recent conversations, reset a whole shared index, or restore historical user
state to eliminate these leftovers.
