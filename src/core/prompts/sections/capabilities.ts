import { McpHub } from "../../../services/mcp/McpHub"

/**
 * コマンドがどこで実行され、シェルの状態が次のコマンドへ引き継がれるか。設定で変わる。
 *
 * 以前は設定によらず「VS Code のターミナルで実行するので対話的なコマンドも使える」「コマンドは
 * 毎回新しいターミナルで実行される」と伝えていた。既定の経路（新しいシェル）では標準入力を
 * 閉じるので前者が誤りで、VS Code のターミナルの経路では状態が引き継がれるので後者が誤りだった。
 * モデルは、引き継がれない変数を次のコマンドで使って失敗し、引き継がれた結果を異常と解釈していた。
 */
function commandShellBehavior(newShellPerCommand: boolean): string {
	if (newShellPerCommand) {
		return "Each command runs in a new shell process with no input (stdin is closed), so a command that waits for keyboard input cannot be answered; pass non-interactive flags instead (for example -y). Shell state does not carry over between commands: variables, environment variables, directory changes, and activated virtual environments are lost when the command exits. Put steps that depend on each other into a single command, and use the cwd parameter to run a command in another directory."
	}
	return "Commands run in the user's VS Code terminal. Within a task, commands run one after another in the same terminal, so variables, environment variables, directory changes, and activated virtual environments carry over to later commands. Without the cwd parameter, a command runs in the terminal's current directory; with it, the terminal first changes to that directory. A command started while another command is still running gets a new terminal, which does not share that state."
}

export function getCapabilitiesSection(cwd: string, mcpHub?: McpHub, newShellPerCommand = true): string {
	return `====

CAPABILITIES

- You have access to tools that let you execute CLI commands on the user's computer, list files, view source code definitions, regex search, read and write files, and ask follow-up questions. These tools help you effectively accomplish a wide range of tasks, such as writing code, making edits or improvements to existing files, understanding the current state of a project, performing system operations, and much more.
- When the user initially gives you a task, a recursive list of all filepaths in the current workspace directory ('${cwd}') will be included in environment_details. This provides an overview of the project's file structure, offering key insights into the project from directory/file names (how developers conceptualize and organize their code) and file extensions (the language used). This can also guide decision-making on which files to explore further. If you need to further explore directories such as outside the current workspace directory, you can use the list_files tool. If you pass 'true' for the recursive parameter, it will list files recursively. Otherwise, it will list files at the top level, which is better suited for generic directories where you don't necessarily need the nested structure, like the Desktop.
- You can use the execute_command tool to run commands on the user's computer whenever you feel it can help accomplish the user's task. When you need to execute a CLI command, you must provide a clear explanation of what the command does. Prefer to execute complex CLI commands over creating executable scripts, since they are more flexible and easier to run. ${commandShellBehavior(newShellPerCommand)}${
		mcpHub
			? `
- You have access to MCP servers that may provide additional tools and resources. Each server may provide different capabilities that you can use to accomplish tasks more effectively.
`
			: ""
	}`
}
