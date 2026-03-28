import type { ModelInfo } from "../model.js"

// Models available on chat.z.ai web interface (free, no API key required)
export type ChatZAiWebModelId = keyof typeof chatZAiWebModels

export const chatZAiWebDefaultModelId: ChatZAiWebModelId = "glm-4.5"

export const chatZAiWebModels = {
	"glm-4.5": {
		maxTokens: 16_384,
		contextWindow: 131_072,
		supportsImages: false,
		supportsPromptCache: false,
		inputPrice: 0,
		outputPrice: 0,
		description:
			"GLM-4.5 via chat.z.ai web interface. Free, no API key required. Comprehensive reasoning, coding, and agent capabilities.",
	},
	"glm-4.5-air": {
		maxTokens: 16_384,
		contextWindow: 131_072,
		supportsImages: false,
		supportsPromptCache: false,
		inputPrice: 0,
		outputPrice: 0,
		description: "GLM-4.5-Air via chat.z.ai web interface. Lightweight and fast, free to use.",
	},
	"glm-4.6": {
		maxTokens: 16_384,
		contextWindow: 131_072,
		supportsImages: false,
		supportsPromptCache: false,
		inputPrice: 0,
		outputPrice: 0,
		description: "GLM-4.6 via chat.z.ai web interface. Free, no API key required.",
	},
} satisfies Record<string, ModelInfo>
