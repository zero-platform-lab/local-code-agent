import { useCallback, useState } from "react"
import { Lock, FilePen, Zap, Plane, ClipboardList, Check, type LucideIcon } from "lucide-react"

import { type AutonomyMode, AUTONOMY_MODE_CYCLE } from "@openai-agent/types"

import { useAppTranslation } from "@/i18n/TranslationContext"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { Popover, PopoverContent, PopoverTrigger, StandardTooltip } from "@/components/ui"
import { useAgentPortal } from "@/components/ui/hooks/useAgentPortal"
import { vscode } from "@/utils/vscode"
import { cn } from "@/lib/utils"

const MODE_META: Record<AutonomyMode, { icon: LucideIcon; labelKey: string; className: string }> = {
	manual: { icon: Lock, labelKey: "chat:autonomy.manual", className: "text-vscode-descriptionForeground" },
	autoEdit: { icon: FilePen, labelKey: "chat:autonomy.autoEdit", className: "text-vscode-charts-blue" },
	auto: { icon: Zap, labelKey: "chat:autonomy.auto", className: "text-vscode-charts-yellow" },
	autopilot: { icon: Plane, labelKey: "chat:autonomy.autopilot", className: "text-vscode-charts-red" },
	plan: { icon: ClipboardList, labelKey: "chat:autonomy.plan", className: "text-vscode-charts-green" },
}

/**
 * 入力欄の下に、いまの自律モード（Claude Code 型の権限のモード）を出す。押すと 5 つの
 * モードの一覧が開き、1 つ選ぶ。
 *
 * 以前は押すたびに次のモードへ切り替わった。目的のモードまで何度も押す必要があり、途中の
 * モード（Autopilot など）を通っていた。順に切り替える操作は Ctrl+Shift+A とコマンド
 * パレットに残す。自律モードは利用者だけが変えられ、モデルは変えられない。
 */
export const AutonomyModeBadge = () => {
	const { t } = useAppTranslation()
	const { autonomyMode } = useExtensionState()
	const [open, setOpen] = useState(false)
	const portalContainer = useAgentPortal("agent-portal")
	const mode: AutonomyMode = autonomyMode ?? "manual"
	const meta = MODE_META[mode]
	const Icon = meta.icon

	const select = useCallback(
		(next: AutonomyMode) => {
			setOpen(false)
			if (next !== mode) {
				vscode.postMessage({ type: "setAutonomyMode", autonomyMode: next })
			}
		},
		[mode],
	)

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<StandardTooltip content={t("chat:autonomy.tooltip", { mode: t(meta.labelKey) })}>
				<PopoverTrigger
					data-testid="autonomy-mode-badge"
					className={cn(
						"flex items-center gap-1 px-1.5 h-5 rounded text-xs whitespace-nowrap",
						"border-0 bg-transparent cursor-pointer hover:bg-vscode-toolbar-hoverBackground",
						meta.className,
					)}>
					<Icon className="w-3.5 h-3.5 shrink-0" />
					<span>{t(meta.labelKey)}</span>
				</PopoverTrigger>
			</StandardTooltip>
			<PopoverContent
				align="start"
				sideOffset={4}
				container={portalContainer}
				className="p-0 overflow-hidden min-w-72 max-w-9/10">
				<div className="py-1" role="listbox" aria-label={t("chat:autonomy.title")}>
					{AUTONOMY_MODE_CYCLE.map((option) => {
						const OptionIcon = MODE_META[option].icon
						const isSelected = option === mode
						return (
							<div
								key={option}
								role="option"
								aria-selected={isSelected}
								onClick={() => select(option)}
								data-testid={`autonomy-mode-option-${option}`}
								className={cn(
									"px-3 py-1 text-xs cursor-pointer flex items-center gap-2",
									"hover:bg-vscode-list-hoverBackground",
									isSelected
										? "bg-vscode-list-activeSelectionBackground text-vscode-list-activeSelectionForeground"
										: "",
								)}>
								<OptionIcon className={cn("w-3.5 h-3.5 shrink-0", MODE_META[option].className)} />
								<div className="flex-1 min-w-0">
									<div className="font-semibold">{t(MODE_META[option].labelKey)}</div>
									<div className="text-xs text-vscode-descriptionForeground">
										{t(`chat:autonomy.description.${option}`)}
									</div>
								</div>
								{isSelected && <Check className="size-4 p-0.5 shrink-0" />}
							</div>
						)
					})}
				</div>
			</PopoverContent>
		</Popover>
	)
}
