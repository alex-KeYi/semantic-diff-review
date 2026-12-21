# Semantic Diff Review

Review large PRs and messy diffs without scrolling through hundreds of changed lines.  
See **which functions, classes, and methods actually changed** — added, modified, or removed — in a clean sidebar.

![Demo](https://raw.githubusercontent.com/alex-KeYi/semantic-diff-review/main/assets/demo.gif)

## Features

- **Changed Symbols sidebar** — groups changes by file and shows only the symbols that changed
- **Added / Modified / Removed** diff icons using native VS Code icons
- **Click to jump** straight to the exact function or class line
- **Auto-refreshes on save** (plus a manual refresh button)
- **Zero config** — uses the Git repo already open in your workspace
- **JS / TS support** via tree-sitter AST parsing (not regex)

## Usage

1. Open a Git repository in VS Code with some uncommitted changes (or a diff against `HEAD`).
2. Click the **Semantic Diff** icon in the left Activity Bar.
3. The **Changed Symbols** panel shows changed functions/classes grouped by file.
4. Click any symbol to jump to its line.

You can also run **`Semantic Diff: Show Changed Symbols`** from the Command Palette (`Ctrl+Shift+P`).

## Requirements

- Git installed and available on your machine
- A workspace opened as a Git repository
- Currently supports `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`

## Why

When a PR touches 40 files and 2,000 lines, most of the diff is noise — formatting, imports, moved code.  
Semantic Diff Review filters the noise and tells you where the real logic changes are so you know where to look first.

## Release Notes

### 0.1.0

- Initial release: changed-symbol sidebar for JS/TS with click-to-jump and auto-refresh.