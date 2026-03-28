import * as crypto from "crypto"

import { Anthropic } from "@anthropic-ai/sdk"

import { chatZAiWebModels, chatZAiWebDefaultModelId, type ModelInfo } from "@roo-code/types"

import { BaseProvider } from "./base-provider"
import type { ApiHandlerOptions } from "../../shared/api"
import type { ApiHandlerCreateMessageMetadata } from "../index"
import type { ApiStream } from "../transform/stream"

// ─── Constants ────────────────────────────────────────────────────────────────

const COMPLETIONS_URL = "https://chat.z.ai/api/v2/chat/completions"
const ANON_TOKEN_URL = "https://chat.z.ai/api/v1/auths/"
// HMAC root key extracted from chat.z.ai frontend JS
const HMAC_ROOT_KEY = "key-@@@@)))()((9))-xxxx&&&%%%%%"

let _feVersion = "prod-fe-1.0.95"

// ─── Token cache ──────────────────────────────────────────────────────────────

interface CachedToken {
	token: string
	userId: string
	expiresAt: number
}

let tokenCache: CachedToken | null = null

async function fetchAnonymousToken(): Promise<{ token: string; userId: string }> {
	if (tokenCache && Date.now() < tokenCache.expiresAt) {
		return { token: tokenCache.token, userId: tokenCache.userId }
	}

	const res = await fetch(ANON_TOKEN_URL, { headers: buildBaseHeaders() })

	if (!res.ok) {
		throw new Error(`chat.z.ai: failed to obtain session token (HTTP ${res.status})`)
	}

	const data = await res.json()
	const token: string = data.token
	const userId: string = data.id ?? data.user_id ?? extractUserIdFromJwt(token) ?? "guest"

	// Cache for 4 minutes — tokens rotate on 5-minute windows
	tokenCache = { token, userId, expiresAt: Date.now() + 4 * 60 * 1000 }
	return { token, userId }
}

function extractUserIdFromJwt(token: string): string | null {
	try {
		const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString())
		for (const key of ["id", "user_id", "uid", "sub"]) {
			if (payload[key] != null) return String(payload[key])
		}
	} catch {
		// ignore malformed token
	}
	return null
}

// ─── Request signing ──────────────────────────────────────────────────────────

function generateSignature(requestId: string, timestamp: number, userId: string, lastUserMessage: string): string {
	const canonical = `requestId,${requestId},timestamp,${timestamp},user_id,${userId}`
	const bodyBase64 = Buffer.from(lastUserMessage).toString("base64")
	const stringToSign = `${canonical}|${bodyBase64}|${timestamp}`

	const timeWindow = Math.floor(timestamp / (5 * 60 * 1000))
	const intermediateKey = crypto.createHmac("sha256", HMAC_ROOT_KEY).update(String(timeWindow)).digest("hex")

	return crypto.createHmac("sha256", intermediateKey).update(stringToSign).digest("hex")
}

// ─── Headers ──────────────────────────────────────────────────────────────────

function buildBaseHeaders(): Record<string, string> {
	return {
		Accept: "application/json, text/event-stream",
		"Accept-Language": "en-US,en;q=0.9",
		"Accept-Encoding": "gzip, deflate, br",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
		"Content-Type": "application/json",
		Pragma: "no-cache",
		"User-Agent":
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
		"Sec-Ch-Ua": '"Chromium";v="140", "Not=A?Brand";v="24", "Google Chrome";v="140"',
		"Sec-Ch-Ua-Mobile": "?0",
		"Sec-Ch-Ua-Platform": '"Windows"',
		"Sec-Fetch-Dest": "empty",
		"Sec-Fetch-Mode": "cors",
		"Sec-Fetch-Site": "same-origin",
		Origin: "https://chat.z.ai",
		Referer: "https://chat.z.ai/",
		"X-Fe-Version": _feVersion,
	}
}

// ─── Message conversion ───────────────────────────────────────────────────────

function extractText(content: string | Anthropic.Messages.ContentBlockParam[]): string {
	if (typeof content === "string") return content
	return content
		.map((block) => {
			if (block.type === "text") return block.text
			if (block.type === "tool_result") {
				if (typeof block.content === "string") return block.content
				if (Array.isArray(block.content)) return extractText(block.content)
			}
			return ""
		})
		.filter(Boolean)
		.join("\n")
}

function convertMessages(
	systemPrompt: string,
	messages: Anthropic.Messages.MessageParam[],
): Array<{ role: string; content: string }> {
	const result: Array<{ role: string; content: string }> = []

	if (systemPrompt) {
		result.push({ role: "system", content: systemPrompt })
	}

	for (const msg of messages) {
		const text = extractText(msg.content)
		if (text.trim()) {
			result.push({ role: msg.role, content: text })
		}
	}

	return result
}

function getLastUserMessage(messages: Anthropic.Messages.MessageParam[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === "user") {
			return extractText(messages[i].content)
		}
	}
	return ""
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export class ChatZAiWebHandler extends BaseProvider {
	private options: ApiHandlerOptions

	constructor(options: ApiHandlerOptions) {
		super()
		this.options = options
	}

	getModel(): { id: string; info: ModelInfo } {
		const id = (this.options.apiModelId as string) ?? chatZAiWebDefaultModelId
		const info = (chatZAiWebModels as Record<string, ModelInfo>)[id] ?? chatZAiWebModels[chatZAiWebDefaultModelId]
		return { id, info }
	}

	async *createMessage(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		_metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream {
		const { token, userId } = await fetchAnonymousToken()

		const { id: model } = this.getModel()
		const convertedMessages = convertMessages(systemPrompt, messages)
		const lastUserMessage = getLastUserMessage(messages)

		const timestamp = Date.now()
		const requestId = crypto.randomUUID()
		const chatId = `chat_${timestamp}_${Math.random().toString(36).substring(7)}`
		const signature = generateSignature(requestId, timestamp, userId, lastUserMessage)

		const now = new Date()
		const dateStr = now.toISOString().replace("T", " ").slice(0, 23)

		const body = {
			stream: true,
			model,
			messages: convertedMessages,
			signature_prompt: lastUserMessage,
			files: [],
			params: {
				temperature: this.options.modelTemperature ?? 0.7,
				top_p: 0.9,
				max_tokens: this.getModel().info.maxTokens,
			},
			extra: {},
			features: {
				image_generation: false,
				web_search: false,
				auto_web_search: false,
				preview_mode: true,
				flags: [],
				features: [
					{ type: "mcp", server: "vibe-coding", status: "hidden" },
					{ type: "mcp", server: "ppt-maker", status: "hidden" },
					{ type: "mcp", server: "image-search", status: "hidden" },
					{ type: "mcp", server: "deep-research", status: "hidden" },
					{ type: "tool_selector", server: "tool_selector", status: "hidden" },
					{ type: "mcp", server: "advanced-search", status: "hidden" },
				],
				enable_thinking: false,
			},
			background_tasks: { title_generation: false, tags_generation: false },
			mcp_servers: [],
			variables: {
				"{{USER_NAME}}": "User",
				"{{USER_LOCATION}}": "Unknown",
				"{{CURRENT_DATETIME}}": dateStr,
				"{{CURRENT_DATE}}": dateStr.slice(0, 10),
				"{{CURRENT_TIME}}": dateStr.slice(11, 19),
				"{{CURRENT_WEEKDAY}}": now.toLocaleDateString("en-US", { weekday: "long" }),
				"{{CURRENT_TIMEZONE}}": "UTC",
				"{{USER_LANGUAGE}}": "en-US",
			},
			model_item: { id: model, name: model, owned_by: "Z.ai" },
			chat_id: chatId,
			id: requestId,
			session_id: crypto.randomUUID(),
			current_user_message_id: requestId,
			current_user_message_parent_id: null,
			tools: null,
		}

		const url = new URL(COMPLETIONS_URL)
		url.searchParams.set("timestamp", String(timestamp))
		url.searchParams.set("requestId", requestId)
		url.searchParams.set("user_id", userId)
		url.searchParams.set("version", "0.0.1")
		url.searchParams.set("platform", "web")
		url.searchParams.set("token", token)
		url.searchParams.set("current_url", `https://chat.z.ai/c/${chatId}`)
		url.searchParams.set("pathname", `/c/${chatId}`)
		url.searchParams.set("signature_timestamp", String(timestamp))

		const headers: Record<string, string> = {
			...buildBaseHeaders(),
			Authorization: `Bearer ${token}`,
			"X-Signature": signature,
			Referer: `https://chat.z.ai/c/${chatId}`,
		}

		const response = await fetch(url.toString(), {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		})

		if (!response.ok) {
			const text = await response.text()
			throw new Error(`chat.z.ai request failed (HTTP ${response.status}): ${text}`)
		}

		if (!response.body) {
			throw new Error("chat.z.ai: empty response body")
		}

		yield* this._parseSSEStream(response.body)
	}

	private async *_parseSSEStream(body: ReadableStream<Uint8Array>): ApiStream {
		const reader = body.getReader()
		const decoder = new TextDecoder()
		let buffer = ""
		let inputTokens = 0
		let outputTokens = 0

		try {
			while (true) {
				const { done, value } = await reader.read()
				if (done) break

				buffer += decoder.decode(value, { stream: true })
				const lines = buffer.split("\n")
				buffer = lines.pop() ?? ""

				for (const line of lines) {
					if (!line.startsWith("data:")) continue
					const dataStr = line.slice(5).trim()

					if (dataStr === "[DONE]" || dataStr === "DONE") break

					let parsed: any
					try {
						parsed = JSON.parse(dataStr)
					} catch {
						continue
					}

					const data = parsed?.data
					if (!data) continue

					// Error in stream
					if (data.error) {
						yield { type: "error", error: "stream_error", message: data.error.detail ?? "Unknown error" }
						return
					}

					// Token usage (usually on the last chunk)
					if (data.usage) {
						inputTokens = data.usage.prompt_tokens ?? inputTokens
						outputTokens = data.usage.completion_tokens ?? outputTokens
					}

					// Stream finished
					if (data.done || data.phase === "done") {
						yield { type: "usage", inputTokens, outputTokens }
						return
					}

					const delta = data.delta_content
					if (!delta) continue

					// Thinking phase → reasoning chunk
					if (data.phase === "thinking") {
						yield { type: "reasoning", text: delta }
						continue
					}

					// Answer / other phases → text chunk
					yield { type: "text", text: delta }
				}
			}
		} finally {
			reader.releaseLock()
		}

		yield { type: "usage", inputTokens, outputTokens }
	}
}
