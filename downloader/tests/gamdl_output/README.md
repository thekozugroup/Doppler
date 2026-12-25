# gamdl 5.0 recordings

`../gamdl5_offline.py --record` runs the installed Click command. It replaces
the temporary directory prefix with `/sample`. All text files here are CLI
output. The account, catalog, errors and placeholder bytes are synthetic.
No media service is contacted. The missing sign-in case uses the real
noninteractive prompt with an empty, temporary home. The script lists each
expected exit code. Handwritten edge cases are inline in the Python tests.

The same script runs Doppler's sign-in and logout commands through the
installed gamdl CLI. A fake account calls the real prompt callbacks with
temporary random responses. The check verifies password and code masking,
file permissions, cancellation and logout. No response may appear in
the command, environment, captured output or saved files. No sign-in
transcript is recorded.

The parallel case holds the first item until another has started. It runs
again against those files with a warm SQLite index and with the index
disabled. Both reruns start with no playlist file. The script checks every
position, including the duplicate, and checks that media files were untouched.

The legacy case creates metadata-only MP4 containers with Apple track IDs
and unrelated paths. It calls the real database scanner. As in both reruns,
any attempt to prepare new media fails the test.

The private playlist cases use library song IDs with different catalog
tags and the original file paths. The CLI reuses every file with the
index on and off. The upstream URL parser checks each catalog and library
address after removing link parameters. Completion order in the recorded
console can vary between runs. The playlist order must stay the same.
