import type OpenAI from "openai"

const EXECUTE_COMMAND_DESCRIPTION = `Request to execute a CLI command on the system. Use this when you need to perform system operations or run specific commands to accomplish any step in the user's task. You must tailor your command to the user's system and provide a clear explanation of what the command does. For command chaining, use the appropriate chaining syntax for the user's shell. To run a command in another directory, set \`cwd\` instead of prefixing it with \`cd <dir> &&\`. Prefer to execute complex CLI commands over creating executable scripts, as they are more flexible and easier to run. Prefer relative commands and paths that avoid location sensitivity for terminal consistency.

Parameters:
- command: (required) The CLI command to execute. This should be valid for the current operating system. Ensure the command is properly formatted and does not contain any harmful instructions.
- cwd: (optional) The working directory to execute the command in
- timeout: (optional) Timeout in seconds. When exceeded, the command keeps running in the background and you receive the output so far. Use this for a command that normally exits but may hang.
- background: (optional) Set to true for commands that do not exit on their own, such as dev servers, file watchers, or anything that waits for requests. The command starts, the tool returns immediately, and you continue the task while it keeps running. Its new output appears in environment_details under "Actively Running Terminals". Without this, the task waits until the command exits.

Example: Starting a dev server and continuing to work
{ "command": "npm run dev", "cwd": null, "timeout": null, "background": true }

Example: Executing ls in a specific directory if directed
{ "command": "ls -la", "cwd": "/home/user/projects", "timeout": null, "background": null }

Example: Using relative paths
{ "command": "touch ./testdata/example.file", "cwd": null, "timeout": null, "background": null }

Example: Running a build and waiting for it to finish
{ "command": "npm run build", "cwd": null, "timeout": null, "background": null }`

const COMMAND_PARAMETER_DESCRIPTION = `Shell command to execute`

const CWD_PARAMETER_DESCRIPTION = `Optional working directory for the command, relative or absolute`

const TIMEOUT_PARAMETER_DESCRIPTION = `Timeout in seconds. When exceeded, the command continues running in the background and output collected so far is returned. Use this for a command that normally exits but may hang`

const BACKGROUND_PARAMETER_DESCRIPTION = `Set to true to start the command and return immediately while it keeps running, for dev servers, file watchers, or anything that does not exit on its own`

export default {
	type: "function",
	function: {
		name: "execute_command",
		description: EXECUTE_COMMAND_DESCRIPTION,
		strict: true,
		parameters: {
			type: "object",
			properties: {
				command: {
					type: "string",
					description: COMMAND_PARAMETER_DESCRIPTION,
				},
				cwd: {
					type: ["string", "null"],
					description: CWD_PARAMETER_DESCRIPTION,
				},
				timeout: {
					type: ["number", "null"],
					description: TIMEOUT_PARAMETER_DESCRIPTION,
				},
				background: {
					type: ["boolean", "null"],
					description: BACKGROUND_PARAMETER_DESCRIPTION,
				},
			},
			required: ["command", "cwd", "timeout", "background"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
