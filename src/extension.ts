import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { Parser, Language, Node } from 'web-tree-sitter';

const execFileAsync = promisify(execFile);

function findGit(): string {
	const candidates = [
		'C:\\Program Files\\Git\\bin\\git.exe',
		'C:\\Program Files\\Git\\cmd\\git.exe',
		'C:\\Program Files (x86)\\Git\\bin\\git.exe',
	];
	for (const c of candidates) {
		if (fs.existsSync(c)) {
			return c;
		}
	}
	return 'git';
}

type ChangeKind = 'added' | 'modified' | 'removed';
interface SymbolChange {
	file: string;
	name: string;
	kind: ChangeKind;
	line: number;
}

interface ExtractedSymbol {
	name: string;
	hash: string;
	line: number;
}

function hashNode(node: Node): string {
	return crypto.createHash('sha1').update(node.text).digest('hex');
}

function extractSymbols(root: Node): Map<string, ExtractedSymbol> {
	const map = new Map<string, ExtractedSymbol>();

	function walk(node: Node) {
		const type = node.type;

		if (
			type === 'function_declaration' ||
			type === 'class_declaration' ||
			type === 'method_definition' ||
			type === 'function_expression' ||
			type === 'arrow_function'
		) {
			let nameNode = node.childForFieldName('name');

			if (!nameNode && node.parent?.type === 'variable_declarator') {
				nameNode = node.parent.childForFieldName('name');
			}

			if (nameNode) {
				const name = nameNode.text;
				const key = `${type}:${name}`;
				map.set(key, {
					name,
					hash: hashNode(node),
					line: node.startPosition.row,
				});
			}
		}

		for (const child of node.children) {
			walk(child);
		}
	}

	walk(root);
	return map;
}

function diffSymbols(
	oldSyms: Map<string, ExtractedSymbol>,
	newSyms: Map<string, ExtractedSymbol>
): { name: string; kind: ChangeKind; line: number }[] {
	const out: { name: string; kind: ChangeKind; line: number }[] = [];

	for (const [key, newSym] of newSyms) {
		const oldSym = oldSyms.get(key);
		if (!oldSym) {
			out.push({ name: newSym.name, kind: 'added', line: newSym.line });
		} else if (oldSym.hash !== newSym.hash) {
			out.push({ name: newSym.name, kind: 'modified', line: newSym.line });
		}
	}

	for (const [key, oldSym] of oldSyms) {
		if (!newSyms.has(key)) {
			out.push({ name: oldSym.name, kind: 'removed', line: oldSym.line });
		}
	}

	return out;
}

async function readOldFile(gitPath: string, cwd: string, relPath: string): Promise<string> {
	try {
		const { stdout } = await execFileAsync(gitPath, ['show', `HEAD:${relPath}`], { cwd });
		return stdout;
	} catch {
		return '';
	}
}

function grammarForFile(file: string): 'typescript' | 'javascript' | null {
	if (file.endsWith('.ts') || file.endsWith('.tsx')) {
		return 'typescript';
	}
	if (file.endsWith('.js') || file.endsWith('.jsx') || file.endsWith('.mjs') || file.endsWith('.cjs')) {
		return 'javascript';
	}
	return null;
}

function getWorkspaceCwd(context: vscode.ExtensionContext): string {
	const folderPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	if (folderPath) {
		return folderPath;
	}
	const root = context.extensionPath || context.extensionUri?.fsPath || process.cwd();
	return path.join(root, '..', 'test-repo');
}

let cachedLanguages: { ts: Language; js: Language } | null = null;

async function loadLanguages(context: vscode.ExtensionContext): Promise<{ ts: Language; js: Language }> {
	if (cachedLanguages) {
		return cachedLanguages;
	}

	const extensionRoot = context.extensionPath || context.extensionUri?.fsPath || '';
	const assetsDir = path.join(extensionRoot, 'assets');

	const coreWasm = fs.existsSync(path.join(assetsDir, 'web-tree-sitter.wasm'))
		? path.join(assetsDir, 'web-tree-sitter.wasm')
		: path.join(assetsDir, 'tree-sitter.wasm');

	await Parser.init({
		locateFile: (file: string) => {
			return coreWasm;
		},
	});

	const ts = await Language.load(path.join(assetsDir, 'tree-sitter-typescript.wasm'));
	const js = await Language.load(path.join(assetsDir, 'tree-sitter-javascript.wasm'));

	cachedLanguages = { ts, js };
	return cachedLanguages;
}

async function findChangedSymbols(
	context: vscode.ExtensionContext
): Promise<{ cwd: string; changes: SymbolChange[]; fileCount: number }> {
	const cwd = getWorkspaceCwd(context);
	const gitPath = findGit();
	const { ts: tsLang, js: jsLang } = await loadLanguages(context);

	const { stdout } = await execFileAsync(gitPath, ['diff', '--name-only', 'HEAD'], { cwd });
	const files = stdout.trim().split('\n').filter(Boolean);

	const allChanges: SymbolChange[] = [];
	let fileCount = 0;

	for (const relFile of files) {
		const lang = grammarForFile(relFile);
		if (!lang) {
			continue;
		}

		const absPath = path.join(cwd, relFile);
		if (!fs.existsSync(absPath)) {
			continue;
		}

		fileCount++;

		const newText = fs.readFileSync(absPath, 'utf8');
		const oldText = await readOldFile(gitPath, cwd, relFile);

		const parser = new Parser();
		parser.setLanguage(lang === 'typescript' ? tsLang : jsLang);

		const oldTree = parser.parse(oldText);
		const newTree = parser.parse(newText);

		if (oldTree && newTree) {
			const oldSyms = extractSymbols(oldTree.rootNode);
			const newSyms = extractSymbols(newTree.rootNode);

			const diffs = diffSymbols(oldSyms, newSyms);
			for (const d of diffs) {
				allChanges.push({
					file: relFile,
					name: d.name,
					kind: d.kind,
					line: d.line,
				});
			}
		}

		parser.delete();
	}

	return { cwd, changes: allChanges, fileCount };
}

// ---- Sidebar Tree View ----

class FileNode {
	constructor(public readonly file: string, public readonly changes: SymbolChange[]) {}
}

class SymbolNode {
	constructor(public readonly change: SymbolChange) {}
}

class ChangedSymbolsProvider implements vscode.TreeDataProvider<FileNode | SymbolNode> {
	private _onDidChangeTreeData = new vscode.EventEmitter<FileNode | SymbolNode | undefined>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

	private fileNodes: FileNode[] = [];

	setChanges(changes: SymbolChange[]) {
		const byFile = new Map<string, SymbolChange[]>();
		for (const c of changes) {
			const list = byFile.get(c.file) ?? [];
			list.push(c);
			byFile.set(c.file, list);
		}
		this.fileNodes = Array.from(byFile.entries()).map(([file, list]) => new FileNode(file, list));
		this._onDidChangeTreeData.fire(undefined);
	}

	getTreeItem(element: FileNode | SymbolNode): vscode.TreeItem {
		if (element instanceof FileNode) {
			const item = new vscode.TreeItem(
				element.file,
				element.changes.length > 0
					? vscode.TreeItemCollapsibleState.Expanded
					: vscode.TreeItemCollapsibleState.None
			);
			item.description = `${element.changes.length}`;
			item.iconPath = new vscode.ThemeIcon('file-code');
			return item;
		}

		const c = element.change;
		const item = new vscode.TreeItem(c.name, vscode.TreeItemCollapsibleState.None);

		if (c.kind === 'added') {
			item.iconPath = new vscode.ThemeIcon('diff-added');
			item.description = 'added';
		} else if (c.kind === 'modified') {
			item.iconPath = new vscode.ThemeIcon('diff-modified');
			item.description = 'modified';
		} else {
			item.iconPath = new vscode.ThemeIcon('diff-removed');
			item.description = 'removed';
		}

		item.tooltip = `${c.file}:${c.line + 1} (${c.kind})`;

		if (c.kind !== 'removed') {
			item.command = {
				command: 'semantic-diff-review.jumpToSymbol',
				title: 'Jump to Symbol',
				arguments: [c],
			};
		}

		return item;
	}

	getChildren(element?: FileNode | SymbolNode): (FileNode | SymbolNode)[] {
		if (!element) {
			return this.fileNodes;
		}
		if (element instanceof FileNode) {
			return element.changes.map(c => new SymbolNode(c));
		}
		return [];
	}
}

export function activate(context: vscode.ExtensionContext) {
	const provider = new ChangedSymbolsProvider();
	const treeView = vscode.window.createTreeView('semantic-diff-review.changedSymbols', {
		treeDataProvider: provider,
		showCollapseAll: true,
	});
	context.subscriptions.push(treeView);

	let refreshTimeout: NodeJS.Timeout | undefined;

	const refresh = async (showEmptyMessage = false) => {
		try {
			const { changes, fileCount } = await findChangedSymbols(context);

			if (fileCount === 0) {
				provider.setChanges([]);
				if (showEmptyMessage) {
					vscode.window.showInformationMessage('No changed JS/TS files found.');
				}
				return;
			}

			provider.setChanges(changes);

			if (changes.length === 0 && showEmptyMessage) {
				vscode.window.showInformationMessage('No symbol changes found in JS/TS files.');
			}
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			vscode.window.showErrorMessage(`Git/Parse error: ${msg}`);
		}
	};

	const scheduleRefresh = () => {
		if (refreshTimeout) {
			clearTimeout(refreshTimeout);
		}
		refreshTimeout = setTimeout(() => {
			void refresh(false);
		}, 400);
	};

	const watcher = vscode.workspace.createFileSystemWatcher('**/*.{ts,tsx,js,jsx,mjs,cjs}');
	watcher.onDidChange(scheduleRefresh);
	watcher.onDidCreate(scheduleRefresh);
	watcher.onDidDelete(scheduleRefresh);
	context.subscriptions.push(watcher);

	context.subscriptions.push(
		vscode.workspace.onDidSaveTextDocument((doc) => {
			if (doc.uri.fsPath.match(/\.(ts|tsx|js|jsx|mjs|cjs)$/i)) {
				scheduleRefresh();
			}
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('semantic-diff-review.showChangedSymbols', () =>
			refresh(true)
		),
		vscode.commands.registerCommand('semantic-diff-review.refreshSymbols', () => refresh(true)),
		vscode.commands.registerCommand(
			'semantic-diff-review.jumpToSymbol',
			async (change: SymbolChange) => {
				const cwd = getWorkspaceCwd(context);
				const fileUri = vscode.Uri.file(path.join(cwd, change.file));
				const doc = await vscode.workspace.openTextDocument(fileUri);
				const editor = await vscode.window.showTextDocument(doc);

				const line = Math.min(change.line, doc.lineCount - 1);
				const pos = new vscode.Position(line, 0);
				const range = new vscode.Range(pos, pos);
				editor.selection = new vscode.Selection(pos, pos);
				editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
			}
		)
	);

	void refresh(false);
}

export function deactivate() {}