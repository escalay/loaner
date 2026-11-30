# Edit code

Find the code, change exactly what needs changing, and check it, without rewriting whole files.

## Steps

1. search_files with a `pattern` (e.g. `def login`) and a `glob` (`*.py`) finds the file and line.
2. read_file with `lines` around it (e.g. `"30-60"`) shows the lines numbered.
3. edit_file with `oldText` copied exactly from what you read (without the line numbers) and `newText`. Several
   changes to one file: `edits`, applied in order, all or none. Its answer shows the changed lines, numbered.
   - "No match found": your oldText differs from the file (whitespace, an older version): read it again.
   - "Found N matches": add surrounding lines to oldText until it is unique, or `replaceAll` for every one.
4. Run the check (tests, a build) with run_command and read its exitCode.

New files go in with write_file (one) or write_files (many). A whole project: PUT …/archive with a tar.gz.
