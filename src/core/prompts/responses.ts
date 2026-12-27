import type { TextBlockParam, ImageBlockParam } from "@openai-agent/types"
import * as path from "path"
import * as diff from "diff"
import { AgentIgnoreController, LOCK_TEXT_SYMBOL } from "../ignore/AgentIgnoreController"
import { AgentProtectedController } from "../protect/AgentProtectedController"

export const formatResponse = {
	toolDenied: () =>
		JSON.stringify({
			status: "denied",
			message: "The user denied this operation.",
		}),

	/** 自動の判定による拒否。利用者の拒否（toolDenied）と区別し、理由を伝える。 */
	toolDeniedAutomatically: (reason: string) =>
		JSON.stringify({
			status: "denied",
			deniedBy: "auto-approval settings",
			message: reason,
		}),

	toolDeniedWithFeedback: (feedback?: string) =>
		JSON.stringify({
			status: "denied",
			feedback,
		}),

	toolApprovedWithFeedback: (feedback?: string) =>
		JSON.stringify({
			status: "approved",
			feedback,
		}),

	toolError: (error?: string) =>
		JSON.stringify({
			status: "error",
			message: "The tool execution failed",
			error,
		}),

	agentIgnoreError: (path: string) =>
		JSON.stringify({
			status: "error",
			type: "access_denied",
			message: "Access blocked by .agentignore",
			path,
			suggestion: "Try to continue without this file, or ask the user to update the .agentignore file",
		}),

	noToolsUsed: () => {
		const instructions = getToolInstructionsReminder()

		return `[ERROR] You did not use a tool in your previous response! Please retry with a tool use.

${instructions}

# Next Steps

If you have completed the user's task, use the attempt_completion tool.
If you require additional information from the user, use the ask_followup_question tool.
Otherwise, if you have not completed the task and do not need additional information, then proceed with the next step of the task.
(This is an automated message, so do not respond to it conversationally.)`
	},

	tooManyMistakes: (feedback?: string) =>
		JSON.stringify({
			status: "guidance",
			feedback,
		}),

	/**
	 * 連続ミスの上限に達したときの立て直しの知らせ（FR-LOOP-09）。直近の失敗を具体的に並べ、
	 * 同じやり方で再試行する前に原因を調べさせる。利用者には確認を出さない。
	 */
	mistakeRecovery: (count: number, failures: readonly { tool?: string; args?: string; error: string }[]) => {
		const lines = failures.map((f, i) => {
			const call = f.tool ? `${f.tool}${f.args ? ` ${f.args}` : ""}` : "(no tool call)"
			return `${i + 1}. ${call} -> ${f.error}`
		})
		const listed = lines.length > 0 ? `Recent failures (oldest first):\n${lines.join("\n")}` : ""
		return [
			`[Recovery notice] Your last ${count} actions failed in a row. Do not retry the same way.`,
			listed,
			"Before your next action, find the cause:",
			"- Re-read the definition of the tool you are calling, and pass every required parameter with the exact name and type it defines.",
			"- Re-read the task and your recent results, and check that this step still makes sense.",
			"- If the same approach keeps failing, choose a different tool or approach. If the task cannot be done as specified, explain why with attempt_completion.",
			"(This is an automated message from the system, not from the user.)",
		]
			.filter(Boolean)
			.join("\n")
	},

	/**
	 * 進んでいない繰り返しの知らせ。道具の結果の末尾に足す（FR-LOOP-10b）。
	 * `replan` 以降は、この作業で書き換えたファイルを挙げて、済んだことを思い出させる。
	 */
	toolRepetition: (level: "nudge" | "replan" | "stop", count: number, changedFiles: string[]) => {
		const head = `[Repetition notice] You have now made this exact call ${count} times while the files were unchanged, and it returned the same result each time. Repeating it will not give you new information.`
		if (level === "nudge") {
			return `${head} Use the result above and take a different step.`
		}
		const done =
			changedFiles.length > 0
				? `Files you have changed in this task: ${changedFiles.join(", ")}.`
				: "You have not changed any files in this task yet."
		const replan = `${head} You are not making progress. Stop and re-plan before the next call: state what is blocking you, check what is already done, and choose a different approach. If the task cannot be completed as specified, explain why with attempt_completion. ${done}`
		return level === "replan" ? replan : `${replan} The task has been paused because of this repetition.`
	},

	missingToolParameterError: (paramName: string) => {
		const instructions = getToolInstructionsReminder()

		return `Missing value for required parameter '${paramName}'. Please retry with complete response.\n\n${instructions}`
	},

	invalidMcpToolArgumentError: (serverName: string, toolName: string) =>
		JSON.stringify({
			status: "error",
			type: "invalid_argument",
			message: "Invalid JSON argument",
			server: serverName,
			tool: toolName,
			suggestion: "Please retry with a properly formatted JSON argument",
		}),

	unknownMcpToolError: (serverName: string, toolName: string, availableTools: string[]) =>
		JSON.stringify({
			status: "error",
			type: "unknown_tool",
			message: "Tool does not exist on server",
			server: serverName,
			tool: toolName,
			available_tools: availableTools.length > 0 ? availableTools : [],
			suggestion: "Please use one of the available tools or check if the server is properly configured",
		}),

	unknownMcpServerError: (serverName: string, availableServers: string[]) =>
		JSON.stringify({
			status: "error",
			type: "unknown_server",
			message: "Server is not configured",
			server: serverName,
			available_servers: availableServers.length > 0 ? availableServers : [],
		}),

	toolResult: (text: string, images?: string[]): string | Array<TextBlockParam | ImageBlockParam> => {
		if (images && images.length > 0) {
			const textBlock: TextBlockParam = { type: "text", text }
			const imageBlocks: ImageBlockParam[] = formatImagesIntoBlocks(images)
			// Placing images after text leads to better results
			return [textBlock, ...imageBlocks]
		} else {
			return text
		}
	},

	imageBlocks: (images?: string[]): ImageBlockParam[] => {
		return formatImagesIntoBlocks(images)
	},

	formatFilesList: (
		absolutePath: string,
		files: string[],
		didHitLimit: boolean,
		rooIgnoreController: AgentIgnoreController | undefined,
		showAgentIgnoredFiles: boolean,
		rooProtectedController?: AgentProtectedController,
	): string => {
		const sorted = files
			.map((file) => {
				// convert absolute path to relative path
				const relativePath = path.relative(absolutePath, file).toPosix()
				return file.endsWith("/") ? relativePath + "/" : relativePath
			})
			// Sort so files are listed under their respective directories to make it clear what files are children of what directories. Since we build file list top down, even if file list is truncated it will show directories that cline can then explore further.
			.sort((a, b) => {
				const aParts = a.split("/") // only works if we use toPosix first
				const bParts = b.split("/")
				for (let i = 0; i < Math.min(aParts.length, bParts.length); i++) {
					if (aParts[i] !== bParts[i]) {
						// If one is a directory and the other isn't at this level, sort the directory first
						if (i + 1 === aParts.length && i + 1 < bParts.length) {
							return -1
						}
						if (i + 1 === bParts.length && i + 1 < aParts.length) {
							return 1
						}
						// Otherwise, sort alphabetically
						return aParts[i].localeCompare(bParts[i], undefined, { numeric: true, sensitivity: "base" })
					}
				}
				// If all parts are the same up to the length of the shorter path,
				// the shorter one comes first
				return aParts.length - bParts.length
			})

		let rooIgnoreParsed: string[] = sorted

		if (rooIgnoreController) {
			rooIgnoreParsed = []
			for (const filePath of sorted) {
				// path is relative to absolute path, not cwd
				// validateAccess expects either path relative to cwd or absolute path
				// otherwise, for validating against ignore patterns like "assets/icons", we would end up with just "icons", which would result in the path not being ignored.
				const absoluteFilePath = path.resolve(absolutePath, filePath)
				const isIgnored = !rooIgnoreController.validateAccess(absoluteFilePath)

				if (isIgnored) {
					// If file is ignored and we're not showing ignored files, skip it
					if (!showAgentIgnoredFiles) {
						continue
					}
					// Otherwise, mark it with a lock symbol
					rooIgnoreParsed.push(LOCK_TEXT_SYMBOL + " " + filePath)
				} else {
					// Check if file is write-protected (only for non-ignored files)
					const isWriteProtected = rooProtectedController?.isWriteProtected(absoluteFilePath) || false
					if (isWriteProtected) {
						rooIgnoreParsed.push("🛡️ " + filePath)
					} else {
						rooIgnoreParsed.push(filePath)
					}
				}
			}
		}
		if (didHitLimit) {
			return `${rooIgnoreParsed.join(
				"\n",
			)}\n\n(File list truncated. Use list_files on specific subdirectories if you need to explore further.)`
		} else if (rooIgnoreParsed.length === 0 || (rooIgnoreParsed.length === 1 && rooIgnoreParsed[0] === "")) {
			return "No files found."
		} else {
			return rooIgnoreParsed.join("\n")
		}
	},

	createPrettyPatch: (filename = "file", oldStr?: string, newStr?: string) => {
		// strings cannot be undefined or diff throws exception
		const patch = diff.createPatch(filename.toPosix(), oldStr || "", newStr || "", undefined, undefined, {
			context: 3,
		})
		const lines = patch.split("\n")
		const prettyPatchLines = lines.slice(4)
		return prettyPatchLines.join("\n")
	},
}

// to avoid circular dependency
const formatImagesIntoBlocks = (images?: string[]): ImageBlockParam[] => {
	return images
		? images.map((dataUrl) => {
				// data:image/png;base64,base64string
				const [rest, base64] = dataUrl.split(",")
				const mimeType = rest.split(":")[1].split(";")[0]
				return {
					type: "image",
					source: { type: "base64", media_type: mimeType, data: base64 },
				} as ImageBlockParam
			})
		: []
}

const toolUseInstructionsReminderNative = `# Reminder: Instructions for Tool Use

Tools are invoked using the platform's native tool calling mechanism. Each tool requires specific parameters as defined in the tool descriptions. Refer to the tool definitions provided in your system instructions for the correct parameter structure and usage examples.

Always ensure you provide all required parameters for the tool you wish to use.`

/**
 * Gets the tool use instructions reminder.
 */
function getToolInstructionsReminder(): string {
	return toolUseInstructionsReminderNative
}
