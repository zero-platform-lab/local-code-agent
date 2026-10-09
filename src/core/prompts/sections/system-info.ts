import os from "os"
import osName from "os-name"

import { BaseTerminal } from "../../../integrations/terminal/BaseTerminal"

/**
 * OS の名前。最初の 1 回だけ調べて覚えておく。
 *
 * `os-name` は Windows で `wmic` と PowerShell を同期に起動し、1 回に約 0.4 秒かかる。
 * その間、拡張ホストはほかの処理を止めて待つ。システムプロンプトを作るたびに調べると、
 * 要求のたびにこの時間がかかっていた。OS の名前は動いている間に変わらない。
 * 調べられなかった場合の代わりの名前も覚えておく（失敗を毎回繰り返さない）。
 */
let osInfoCache: string | undefined

function getOsInfo(): string {
	if (osInfoCache === undefined) {
		try {
			osInfoCache = osName()
		} catch (_error) {
			// Fallback when os-name fails (e.g., PowerShell not available on Windows)
			osInfoCache = `${os.platform()} ${os.release()}`
		}
	}
	return osInfoCache
}

export function getSystemInfoSection(cwd: string): string {
	const osInfo = getOsInfo()

	const details = `====

SYSTEM INFORMATION

Operating System: ${osInfo}
Default Shell: ${BaseTerminal.getCommandShell()}
Home Directory: ${os.homedir().toPosix()}
Current Workspace Directory: ${cwd.toPosix()}

The Current Workspace Directory is the active VS Code project directory, and is therefore the default directory for all tool operations. Commands start in the current workspace directory unless you set the cwd parameter (CAPABILITIES says whether a directory change carries over to later commands). Changing directories in a command does not modify the workspace directory, because you do not have access to change the workspace directory. When the user initially gives you a task, a recursive list of all filepaths in the current workspace directory ('/test/path') will be included in environment_details. This provides an overview of the project's file structure, offering key insights into the project from directory/file names (how developers conceptualize and organize their code) and file extensions (the language used). This can also guide decision-making on which files to explore further. If you need to further explore directories such as outside the current workspace directory, you can use the list_files tool. If you pass 'true' for the recursive parameter, it will list files recursively. Otherwise, it will list files at the top level, which is better suited for generic directories where you don't necessarily need the nested structure, like the Desktop.`

	return details
}
