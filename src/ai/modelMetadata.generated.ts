import type { ModelMetadata } from "./modelMetadata.js";

export const GENERATED_MODELS_DEV_METADATA: Record<string, Record<string, ModelMetadata>> =
{
  "deepseek": {
    "deepseek-flash": {
      "displayName": "DeepSeek V4.1 Flash",
      "description": "DeepSeek V4.1 Flash model for reasoning and agentic coding",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-09-10",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.003
      }
    },
    "deepseek-v4-flash": {
      "displayName": "DeepSeek V4 Flash",
      "description": "DeepSeek V4.1 Flash model for reasoning and agentic coding",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-09-10",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.003
      }
    },
    "deepseek-v4-flash-vision-exp": {
      "displayName": "DeepSeek V4 Flash Vision Exp",
      "description": "DeepSeek V4.1 Flash model for reasoning and agentic coding",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-09-10",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.003
      }
    },
    "deepseek-v4-pro": {
      "displayName": "DeepSeek V4 Pro",
      "description": "DeepSeek V4 Pro snapshot with million-token context and support for thinking and non-thinking modes",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.435,
        "outputPerMillionTokens": 0.87,
        "cacheReadPerMillionTokens": 0.003625
      }
    }
  },
  "openai": {
    "gpt-3.5-turbo": {
      "displayName": "GPT-3.5-turbo",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2021-09-01",
      "structuredOutput": false,
      "lastUpdated": "2023-11-06",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 1.5,
        "cacheReadPerMillionTokens": 0
      }
    },
    "gpt-4": {
      "displayName": "GPT-4",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 8192,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-11",
      "structuredOutput": false,
      "lastUpdated": "2024-04-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 30,
        "outputPerMillionTokens": 60
      }
    },
    "gpt-4-turbo": {
      "displayName": "GPT-4 Turbo",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12",
      "structuredOutput": false,
      "lastUpdated": "2024-04-09",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 30
      }
    },
    "gpt-4.1": {
      "displayName": "GPT-4.1",
      "description": "Long-lived GPT workhorse for coding, instruction following, and production apps",
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 8,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "gpt-4.1-mini": {
      "displayName": "GPT-4.1 mini",
      "description": "Affordable GPT-4.1 lane for fast coding help and structured extraction",
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 1.6,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "gpt-4.1-nano": {
      "displayName": "GPT-4.1 nano",
      "description": "Tiny GPT-4.1 option for classification, routing, and very high-volume tasks",
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04-14",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "gpt-4o": {
      "displayName": "GPT-4o",
      "description": "Omni-era GPT for multimodal chat, practical coding, and general assistants",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-08-06",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "gpt-4o-2024-05-13": {
      "displayName": "GPT-4o (2024-05-13)",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-05-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 15
      }
    },
    "gpt-4o-2024-08-06": {
      "displayName": "GPT-4o (2024-08-06)",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-08-06",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "gpt-4o-2024-11-20": {
      "displayName": "GPT-4o (2024-11-20)",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-11-20",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "gpt-4o-mini": {
      "displayName": "GPT-4o mini",
      "description": "Small omni GPT for cheap multimodal assistance and production-scale traffic",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-07-18",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gpt-5": {
      "displayName": "GPT-5",
      "description": "Original GPT-5 workhorse for reasoning, coding, writing, and tool workflows",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-07",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125
      }
    },
    "gpt-5-mini": {
      "displayName": "GPT-5 Mini",
      "description": "Small GPT-5 for responsive agents, coding help, and everyday automation",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-07",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "gpt-5-nano": {
      "displayName": "GPT-5 Nano",
      "description": "Tiny GPT-5 lane for routing, extraction, classification, and bulk jobs",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-07",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.005
      }
    },
    "gpt-5-pro": {
      "displayName": "GPT-5 Pro",
      "description": "Higher-accuracy GPT-5 tier for tough analysis, coding reviews, and planning",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 272000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-10-06",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 15,
        "outputPerMillionTokens": 120
      }
    },
    "gpt-5.1": {
      "displayName": "GPT-5.1",
      "description": "Sharper GPT-5 generation for coding, product work, and tool-assisted tasks",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-11-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125
      }
    },
    "gpt-5.2": {
      "displayName": "GPT-5.2",
      "description": "Reliable GPT generation for broad coding, writing, and tool-assisted product work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-12-11",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "gpt-5.2-chat-latest": {
      "displayName": "GPT-5.2 Chat",
      "description": "Chat-tuned GPT model for conversational assistance, writing, and tool workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium"
      ],
      "thinkingLevelMap": {
        "medium": "medium"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-12-11",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "gpt-5.2-pro": {
      "displayName": "GPT-5.2 Pro",
      "description": "Higher-accuracy GPT-5.2 variant for tougher reasoning and review workflows",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": false,
      "lastUpdated": "2025-12-11",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 21,
        "outputPerMillionTokens": 168
      }
    },
    "gpt-5.3-chat-latest": {
      "displayName": "GPT-5.3 Chat (latest)",
      "description": "Chat-tuned GPT model for conversational assistance, writing, and tool workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-03",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "gpt-5.3-codex": {
      "displayName": "GPT-5.3 Codex",
      "description": "Coding-optimized GPT model for repository edits, reviews, and agentic software work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-02-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "gpt-5.3-codex-spark": {
      "displayName": "GPT-5.3 Codex Spark",
      "description": "Coding-optimized GPT model for repository edits, reviews, and agentic software work",
      "contextWindow": 128000,
      "maxInputTokens": 100000,
      "maxOutputTokens": 32000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-02-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "gpt-5.4": {
      "displayName": "GPT-5.4",
      "description": "Agent-ready GPT for coding and computer-use workflows at a lower cost",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.25
      }
    },
    "gpt-5.4-mini": {
      "displayName": "GPT-5.4 mini",
      "description": "Strong small GPT for coding subagents, quick tool use, and high-volume work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-17",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 4.5,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gpt-5.4-nano": {
      "displayName": "GPT-5.4 nano",
      "description": "Cheapest GPT-5.4 lane for simple routing, extraction, and bulk automation",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-17",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.25,
        "cacheReadPerMillionTokens": 0.02
      }
    },
    "gpt-5.4-pro": {
      "displayName": "GPT-5.4 Pro",
      "description": "More exact GPT-5.4 tier for demanding professional reasoning and agent tasks",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": false,
      "lastUpdated": "2026-03-05",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 30,
        "outputPerMillionTokens": 180
      }
    },
    "gpt-5.5": {
      "displayName": "GPT-5.5",
      "description": "Default frontier GPT for coding, computer use, research, and knowledge work",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-12-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 30,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "gpt-5.5-pro": {
      "displayName": "GPT-5.5 Pro",
      "description": "Highest-accuracy GPT-5.5 tier for slower, precision-heavy reasoning and coding",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-12-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 30,
        "outputPerMillionTokens": 180
      }
    },
    "gpt-5.6": {
      "displayName": "GPT-5.6",
      "description": "Frontier GPT-5.6 model for complex professional work, coding, and agentic workflows",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 4,
        "outputPerMillionTokens": 20,
        "cacheReadPerMillionTokens": 0.4,
        "cacheWritePerMillionTokens": 5
      }
    },
    "gpt-5.6-luna": {
      "displayName": "GPT-5.6 Luna",
      "description": "Cost-efficient GPT-5.6 model for fast, high-volume workloads",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.02,
        "cacheWritePerMillionTokens": 0.25
      }
    },
    "gpt-5.6-sol": {
      "displayName": "GPT-5.6 Sol",
      "description": "Frontier GPT-5.6 model for complex professional work, coding, and agentic workflows",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 4,
        "outputPerMillionTokens": 20,
        "cacheReadPerMillionTokens": 0.4,
        "cacheWritePerMillionTokens": 5
      }
    },
    "gpt-5.6-terra": {
      "displayName": "GPT-5.6 Terra",
      "description": "Balanced GPT-5.6 model for capable, cost-efficient everyday work",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "gpt-6-astra": {
      "displayName": "GPT-6 Astra",
      "description": "GPT-6 Astra is OpenAI's most capable model for complex reasoning, coding, computer use, research, and document creation.",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-04-30",
      "structuredOutput": true,
      "lastUpdated": "2026-09-04",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 1,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "gpt-realtime-2.1": {
      "displayName": "GPT-Realtime-2.1",
      "description": "Realtime speech-to-speech model with configurable reasoning, tool use, and robust voice-agent behavior",
      "contextWindow": 128000,
      "maxInputTokens": 96000,
      "maxOutputTokens": 32000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": false,
      "lastUpdated": "2026-07-06",
      "modalities": {
        "input": [
          "text",
          "audio",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 4,
        "outputPerMillionTokens": 24,
        "cacheReadPerMillionTokens": 0.4
      }
    },
    "o1": {
      "displayName": "o1",
      "description": "O-series reasoning model for hard analysis, math, coding, and planning",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-12-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 15,
        "outputPerMillionTokens": 60,
        "cacheReadPerMillionTokens": 7.5
      }
    },
    "o1-pro": {
      "displayName": "o1-pro",
      "description": "O-series reasoning model for hard analysis, math, coding, and planning",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2025-03-19",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 150,
        "outputPerMillionTokens": 600
      }
    },
    "o3": {
      "displayName": "o3",
      "description": "Deliberate o-series reasoner for hard math, coding, and multi-step analysis",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-04-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 8,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "o3-mini": {
      "displayName": "o3-mini",
      "description": "Smaller o-series reasoner for economical coding, math, and planning tasks",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-01-29",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.55
      }
    },
    "o3-pro": {
      "displayName": "o3-pro",
      "description": "High-effort o3 tier for difficult technical reasoning and careful answers",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-06-10",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 20,
        "outputPerMillionTokens": 80
      }
    },
    "o4-mini": {
      "displayName": "o4-mini",
      "description": "Fast o-series model for compact reasoning, coding, and tool use",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-04-16",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.275
      }
    },
    "text-embedding-3-large": {
      "displayName": "text-embedding-3-large",
      "description": "Embedding model for semantic search, retrieval, clustering, and ranking pipelines",
      "contextWindow": 8191,
      "maxOutputTokens": 3072,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-01",
      "lastUpdated": "2024-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.13,
        "outputPerMillionTokens": 0
      }
    },
    "text-embedding-3-small": {
      "displayName": "text-embedding-3-small",
      "description": "Embedding model for semantic search, retrieval, clustering, and ranking pipelines",
      "contextWindow": 8191,
      "maxOutputTokens": 1536,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-01",
      "lastUpdated": "2024-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.02,
        "outputPerMillionTokens": 0
      }
    },
    "text-embedding-ada-002": {
      "displayName": "text-embedding-ada-002",
      "description": "Embedding model for semantic search, retrieval, clustering, and ranking pipelines",
      "contextWindow": 8192,
      "maxOutputTokens": 1536,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2022-12",
      "lastUpdated": "2022-12-15",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0
      }
    }
  },
  "anthropic": {
    "claude-fable-5": {
      "displayName": "Claude Fable 5",
      "description": "Claude model for creative writing, analysis, and controlled agent workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 1,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "claude-fable-5-1": {
      "displayName": "Claude Fable 5.1",
      "description": "Claude model for demanding reasoning and long-horizon agentic work",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-06",
      "structuredOutput": true,
      "lastUpdated": "2026-09-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 0.25,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "claude-haiku-4-5": {
      "displayName": "Claude Haiku 4.5 (latest)",
      "description": "Fast Claude lane for lightweight agents, office tasks, and responsive chat",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-02-28",
      "structuredOutput": true,
      "lastUpdated": "2025-10-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 5,
        "cacheReadPerMillionTokens": 0.1,
        "cacheWritePerMillionTokens": 1.25
      }
    },
    "claude-haiku-4-5-20251001": {
      "displayName": "Claude Haiku 4.5",
      "description": "Fast Claude model for responsive assistance, classification, and lightweight agents",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-02-28",
      "structuredOutput": true,
      "lastUpdated": "2025-10-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 5,
        "cacheReadPerMillionTokens": 0.1,
        "cacheWritePerMillionTokens": 1.25
      }
    },
    "claude-opus-4-5": {
      "displayName": "Claude Opus 4.5 (latest)",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2025-11-24",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "claude-opus-4-5-20251101": {
      "displayName": "Claude Opus 4.5",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2025-11-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "claude-opus-4-6": {
      "displayName": "Claude Opus 4.6",
      "description": "High-end Claude for difficult coding, planning, and slower expert reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "claude-opus-4-7": {
      "displayName": "Claude Opus 4.7",
      "description": "Stronger Opus tier for advanced software work and high-stakes reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01-31",
      "structuredOutput": true,
      "lastUpdated": "2026-04-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "claude-opus-4-8": {
      "displayName": "Claude Opus 4.8",
      "description": "Top Claude Opus tier for the hardest reasoning, coding, and long-horizon agents",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "claude-opus-5": {
      "displayName": "Claude Opus 5",
      "description": "Strongest Claude Opus model for coding, agents, and professional work",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-05",
      "structuredOutput": true,
      "lastUpdated": "2026-07-24",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "claude-sonnet-4-5": {
      "displayName": "Claude Sonnet 4.5 (latest)",
      "description": "Balanced Claude model for coding, analysis, agent workflows, and cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-07-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-29",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3,
        "cacheWritePerMillionTokens": 3.75
      }
    },
    "claude-sonnet-4-5-20250929": {
      "displayName": "Claude Sonnet 4.5",
      "description": "Balanced Claude model for coding, analysis, agent workflows, and cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-07-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-29",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3,
        "cacheWritePerMillionTokens": 3.75
      }
    },
    "claude-sonnet-4-6": {
      "displayName": "Claude Sonnet 4.6",
      "description": "Claude workhorse for coding agents, careful analysis, and production cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3,
        "cacheWritePerMillionTokens": 3.75
      }
    },
    "claude-sonnet-5": {
      "displayName": "Claude Sonnet 5",
      "description": "Everyday Claude agent model for coding, planning, browsing, and general work",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01-31",
      "structuredOutput": true,
      "lastUpdated": "2026-06-30",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    }
  },
  "gemini": {
    "deep-research-max-preview-04-2026": {
      "displayName": "Deep Research Max Preview (Apr-21-2026)",
      "description": "Maximum-comprehensiveness agentic researcher for multi-step investigation, synthesis, and cited reports",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "deep-research-preview-04-2026": {
      "displayName": "Deep Research Preview (Apr-21-2026)",
      "description": "Agentic model for autonomous multi-step research, synthesis, and cited reports",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "gemini-2.5-computer-use-preview-10-2025": {
      "displayName": "Gemini 2.5 Computer Use Preview 10-2025",
      "description": "Specialized Gemini 2.5 model for browser-control agents that automate UI tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2025-10-07",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10
      }
    },
    "gemini-2.5-flash": {
      "displayName": "Gemini 2.5 Flash",
      "description": "Fast Gemini workhorse for multimodal apps where latency and price matter",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "gemini-2.5-flash-image": {
      "displayName": "Nano Banana",
      "description": "Nano Banana image model for fast generation, edits, and character-consistent assets",
      "contextWindow": 32768,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06",
      "lastUpdated": "2025-08-26",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 30,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gemini-2.5-flash-lite": {
      "displayName": "Gemini 2.5 Flash-Lite",
      "description": "Lean Gemini 2.5 lane for cheap multimodal traffic and quick agents",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.01
      }
    },
    "gemini-2.5-pro": {
      "displayName": "Gemini 2.5 Pro",
      "description": "Google's proven reasoning model for coding, math, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125
      }
    },
    "gemini-3-flash-preview": {
      "displayName": "Gemini 3 Flash Preview",
      "description": "New Gemini flash lane bringing frontier-style multimodal reasoning to cheaper runs",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-12-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.05
      }
    },
    "gemini-3-pro-image": {
      "displayName": "Nano Banana Pro",
      "description": "Nano Banana Pro for higher-fidelity image generation and design-heavy edits",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 120
      }
    },
    "gemini-3-pro-image-preview": {
      "displayName": "Nano Banana Pro",
      "description": "Nano Banana Pro for higher-fidelity image generation and design-heavy edits",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2025-11-20",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 120
      }
    },
    "gemini-3.1-flash-image": {
      "displayName": "Nano Banana 2",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 65536,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 60
      }
    },
    "gemini-3.1-flash-image-preview": {
      "displayName": "Nano Banana 2",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 65536,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2026-02-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 60
      }
    },
    "gemini-3.1-flash-lite": {
      "displayName": "Gemini 3.1 Flash Lite",
      "description": "Low-latency Gemini model for high-volume multimodal and agent workloads",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1.5,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "gemini-3.1-flash-lite-image": {
      "displayName": "Nano Banana 2 Lite",
      "description": "Fastest, most cost-efficient Gemini image model for high-volume 1K generation and editing",
      "contextWindow": 65536,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": false,
      "lastUpdated": "2026-06-30",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 30
      }
    },
    "gemini-3.1-flash-lite-preview": {
      "displayName": "Gemini 3.1 Flash Lite Preview",
      "description": "Legacy model retained for compatibility with older integrations",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-03-03",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1.5,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "gemini-3.1-flash-live-preview": {
      "displayName": "Gemini 3.1 Flash Live Preview",
      "description": "High-quality, low-latency Live API model for real-time dialogue and voice-first AI applications",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": false,
      "lastUpdated": "2026-03-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 4.5
      }
    },
    "gemini-3.1-pro-preview": {
      "displayName": "Gemini 3.1 Pro Preview",
      "description": "Reasoning-first Gemini preview for agentic coding and complex problem solving",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-02-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "gemini-3.1-pro-preview-customtools": {
      "displayName": "Gemini 3.1 Pro Preview Custom Tools",
      "description": "Advanced Gemini model for complex reasoning, coding, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-02-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "gemini-3.5-flash": {
      "displayName": "Gemini 3.5 Flash",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.5,
        "outputPerMillionTokens": 9,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "gemini-3.5-flash-lite": {
      "displayName": "Gemini 3.5 Flash Lite",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "gemini-3.5-live-translate-preview": {
      "displayName": "Gemini 3.5 Live Translate Preview",
      "description": "Low-latency audio-to-audio model for real-time speech translation across 70+ languages",
      "contextWindow": 16384,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "lastUpdated": "2026-06-09",
      "modalities": {
        "input": [
          "audio"
        ],
        "output": [
          "audio",
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3.5,
        "outputPerMillionTokens": 21
      }
    },
    "gemini-3.6-flash": {
      "displayName": "Gemini 3.6 Flash",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gemini-3.7-flash": {
      "displayName": "Gemini 3.7 Flash",
      "description": "High-efficiency Gemini model for agentic workflows, coding, and multimodal reasoning",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-08-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gemini-3.8-flash": {
      "displayName": "Gemini 3.8 Flash",
      "description": "Google's most intelligent Flash model, engineered for long-horizon software engineering, autonomous agents, and complex enterprise workflows",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gemini-embedding-001": {
      "displayName": "Gemini Embedding 001",
      "description": "Embedding model for semantic search, retrieval, clustering, and ranking pipelines",
      "contextWindow": 2048,
      "maxOutputTokens": 1,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-05",
      "lastUpdated": "2025-05-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0
      }
    },
    "gemini-embedding-2": {
      "displayName": "Gemini Embedding 2",
      "description": "Multimodal embedding model mapping text, images, video, audio, and PDFs into a unified embedding space",
      "contextWindow": 8192,
      "maxOutputTokens": 1,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-11",
      "lastUpdated": "2026-04-22",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0
      }
    },
    "gemini-flash-latest": {
      "displayName": "Gemini Flash Latest",
      "description": "High-efficiency Gemini model for agentic workflows, coding, and multimodal reasoning",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-08-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "gemini-flash-lite-latest": {
      "displayName": "Gemini Flash-Lite Latest",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "gemma-4-26b-a4b-it": {
      "displayName": "Gemma 4 26B A4B IT",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "gemma-4-31b-it": {
      "displayName": "Gemma 4 31B IT",
      "description": "Largest Gemma 4 instruction model for open, self-hosted chat and reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "lyria-3-clip-preview": {
      "displayName": "Lyria 3 Clip Preview",
      "description": "Music generation model for short 30-second clips, loops, and previews from text or image prompts",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-03-25",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "lyria-3-pro-preview": {
      "displayName": "Lyria 3 Pro Preview",
      "description": "Music generation model for full-length songs from text or images with vocals and structure",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-03-25",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    }
  },
  "kimi": {
    "kimi-k2.6": {
      "displayName": "Kimi K2.6",
      "description": "Multimodal Kimi workhorse for agent loops, coding tasks, and visual context",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.95,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.16
      }
    },
    "kimi-k2.7-code": {
      "displayName": "Kimi K2.7 Code",
      "description": "Coding-focused Kimi model, stronger on long-horizon repo work with less overthinking",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.95,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.19
      }
    },
    "kimi-k2.7-code-highspeed": {
      "displayName": "Kimi K2.7 Code HighSpeed",
      "description": "Coding-focused Kimi model, stronger on long-horizon repo work with less overthinking",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.9,
        "outputPerMillionTokens": 8,
        "cacheReadPerMillionTokens": 0.38
      }
    },
    "kimi-k3": {
      "displayName": "Kimi K3",
      "description": "Multimodal Kimi model with 1M context and toggleable max-effort thinking for long-horizon agent work",
      "contextWindow": 1048576,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3
      }
    }
  },
  "kimi-cn": {
    "kimi-k2.6": {
      "displayName": "Kimi K2.6",
      "description": "Multimodal Kimi workhorse for agent loops, coding tasks, and visual context",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.95,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.16
      }
    },
    "kimi-k2.7-code": {
      "displayName": "Kimi K2.7 Code",
      "description": "Coding-focused Kimi model, stronger on long-horizon repo work with less overthinking",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.95,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.19
      }
    },
    "kimi-k2.7-code-highspeed": {
      "displayName": "Kimi K2.7 Code HighSpeed",
      "description": "Coding-focused Kimi model, stronger on long-horizon repo work with less overthinking",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.9,
        "outputPerMillionTokens": 8,
        "cacheReadPerMillionTokens": 0.38
      }
    },
    "kimi-k3": {
      "displayName": "Kimi K3",
      "description": "Multimodal Kimi model with 1M context and toggleable max-effort thinking for long-horizon agent work",
      "contextWindow": 1048576,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3
      }
    }
  },
  "kimi-coding": {
    "k3": {
      "displayName": "Kimi K3",
      "description": "Multimodal Kimi model with 1M context and toggleable max-effort thinking for long-horizon agent work",
      "contextWindow": 1048576,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "k3-256k": {
      "displayName": "Kimi K3-256K",
      "description": "256K-context version of Kimi K3, reducing token consumption for shorter coding sessions",
      "contextWindow": 262144,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-16",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "kimi-for-coding": {
      "displayName": "Kimi K2.7 Code",
      "description": "Coding-focused Kimi model, stronger on long-horizon repo work with less overthinking",
      "contextWindow": 1048576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "kimi-for-coding-highspeed": {
      "displayName": "Kimi For Coding HighSpeed",
      "description": "Lower-latency Kimi Code variant for interactive edits and coding-agent loops",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    }
  },
  "qwen": {
    "deepseek-r1": {
      "displayName": "DeepSeek R1",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 2.294
      }
    },
    "deepseek-r1-0528": {
      "displayName": "DeepSeek R1 0528",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-05-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 2.294
      }
    },
    "deepseek-r1-distill-llama-70b": {
      "displayName": "DeepSeek R1 Distill Llama 70B",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.861
      }
    },
    "deepseek-r1-distill-llama-8b": {
      "displayName": "DeepSeek R1 Distill Llama 8B",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "deepseek-r1-distill-qwen-1-5b": {
      "displayName": "DeepSeek R1 Distill Qwen 1.5B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "deepseek-r1-distill-qwen-14b": {
      "displayName": "DeepSeek R1 Distill Qwen 14B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.431
      }
    },
    "deepseek-r1-distill-qwen-32b": {
      "displayName": "DeepSeek R1 Distill Qwen 32B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.861
      }
    },
    "deepseek-r1-distill-qwen-7b": {
      "displayName": "DeepSeek R1 Distill Qwen 7B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.072,
        "outputPerMillionTokens": 0.144
      }
    },
    "deepseek-v3": {
      "displayName": "DeepSeek V3",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 65536,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2024-12-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 1.147
      }
    },
    "deepseek-v3-1": {
      "displayName": "DeepSeek V3.1",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 1.721
      }
    },
    "deepseek-v3-2-exp": {
      "displayName": "DeepSeek V3.2 Exp",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.431
      }
    },
    "deepseek-v4-flash": {
      "displayName": "DeepSeek V4 Flash",
      "description": "Fast DeepSeek V4 lane for economical reasoning, coding, and long-context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-04-24",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.14,
        "outputPerMillionTokens": 0.28,
        "cacheReadPerMillionTokens": 0.0028
      }
    },
    "deepseek-v4-pro": {
      "displayName": "DeepSeek V4 Pro",
      "description": "Open MoE flagship with million-token context for coding and long agent runs",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-04-24",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.435,
        "outputPerMillionTokens": 0.87,
        "cacheReadPerMillionTokens": 0.003625
      }
    },
    "glm-5": {
      "displayName": "GLM-5",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 202752,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-02-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.573,
        "outputPerMillionTokens": 2.58
      }
    },
    "glm-5.1": {
      "displayName": "GLM-5.1",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 202752,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.825,
        "outputPerMillionTokens": 3.301,
        "cacheReadPerMillionTokens": 0.17
      }
    },
    "glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 3.851,
        "cacheReadPerMillionTokens": 0.275,
        "cacheWritePerMillionTokens": 0
      }
    },
    "kimi-k2-thinking": {
      "displayName": "Moonshot Kimi K2 Thinking",
      "description": "Kimi reasoning model for long-horizon research, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-11-06",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 2.294
      }
    },
    "kimi-k2.5": {
      "displayName": "Moonshot Kimi K2.5",
      "description": "Kimi multimodal agent model for visual understanding, coding, and planning",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": false,
      "lastUpdated": "2026-01-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 2.411
      }
    },
    "kimi-k2.6": {
      "displayName": "Moonshot Kimi K2.6",
      "description": "Kimi multimodal agent model for visual understanding, coding, and planning",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": false,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.929,
        "outputPerMillionTokens": 3.858
      }
    },
    "kimi/kimi-k2.5": {
      "displayName": "kimi/kimi-k2.5",
      "description": "Kimi multimodal agent model for visual understanding, coding, and planning",
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-01-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "MiniMax-M2.5": {
      "displayName": "MiniMax-M2.5",
      "description": "MiniMax model for chat, coding, office work, and agentic tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-02-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2
      }
    },
    "MiniMax/MiniMax-M2.7": {
      "displayName": "MiniMax-M2.7",
      "description": "MiniMax model for chat, coding, office work, and agentic tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-03-18",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.06,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "moonshot-kimi-k2-instruct": {
      "displayName": "Moonshot Kimi K2 Instruct",
      "description": "Kimi model for long-context chat, coding, and agentic reasoning",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-01-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 2.294
      }
    },
    "qvq-max": {
      "displayName": "QVQ Max",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-03-25",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.147,
        "outputPerMillionTokens": 4.588
      }
    },
    "qwen-deep-research": {
      "displayName": "Qwen Deep Research",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 7.742,
        "outputPerMillionTokens": 23.367
      }
    },
    "qwen-doc-turbo": {
      "displayName": "Qwen Doc Turbo",
      "description": "Efficient Qwen model for fast chat, extraction, and high-volume workloads",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.087,
        "outputPerMillionTokens": 0.144
      }
    },
    "qwen-flash": {
      "displayName": "Qwen Flash",
      "description": "Efficient Qwen model for fast chat, extraction, and high-volume workloads",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.022,
        "outputPerMillionTokens": 0.216
      }
    },
    "qwen-long": {
      "displayName": "Qwen Long",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 10000000,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.072,
        "outputPerMillionTokens": 0.287
      }
    },
    "qwen-math-plus": {
      "displayName": "Qwen Math Plus",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 4096,
      "maxOutputTokens": 3072,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 1.721
      }
    },
    "qwen-math-turbo": {
      "displayName": "Qwen Math Turbo",
      "description": "Efficient Qwen model for fast chat, extraction, and high-volume workloads",
      "contextWindow": 4096,
      "maxOutputTokens": 3072,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.861
      }
    },
    "qwen-max": {
      "displayName": "Qwen Max",
      "description": "Flagship Qwen model for complex reasoning, coding, and agentic workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.345,
        "outputPerMillionTokens": 1.377
      }
    },
    "qwen-mt-plus": {
      "displayName": "Qwen-MT Plus",
      "description": "Translation model for multilingual conversion, localization, and cross-language workflows",
      "contextWindow": 16384,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.259,
        "outputPerMillionTokens": 0.775
      }
    },
    "qwen-mt-turbo": {
      "displayName": "Qwen-MT Turbo",
      "description": "Translation model for multilingual conversion, localization, and cross-language workflows",
      "contextWindow": 16384,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.101,
        "outputPerMillionTokens": 0.28
      }
    },
    "qwen-omni-turbo": {
      "displayName": "Qwen-Omni Turbo",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 32768,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-03-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.058,
        "outputPerMillionTokens": 0.23
      }
    },
    "qwen-omni-turbo-realtime": {
      "displayName": "Qwen-Omni Turbo Realtime",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 32768,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-05-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.23,
        "outputPerMillionTokens": 0.918
      }
    },
    "qwen-plus": {
      "displayName": "Qwen Plus",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.115,
        "outputPerMillionTokens": 0.287,
        "cacheReadPerMillionTokens": 0.012,
        "cacheWritePerMillionTokens": 0.144
      }
    },
    "qwen-plus-character": {
      "displayName": "Qwen Plus Character",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.115,
        "outputPerMillionTokens": 0.287
      }
    },
    "qwen-turbo": {
      "displayName": "Qwen Turbo",
      "description": "Efficient Qwen model for fast chat, extraction, and high-volume workloads",
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-07-15",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.044,
        "outputPerMillionTokens": 0.087
      }
    },
    "qwen-vl-max": {
      "displayName": "Qwen-VL Max",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-08-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.23,
        "outputPerMillionTokens": 0.574
      }
    },
    "qwen-vl-ocr": {
      "displayName": "Qwen-VL OCR",
      "description": "OCR model for extracting structured text from documents and screenshots",
      "contextWindow": 34096,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-04-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.717,
        "outputPerMillionTokens": 0.717
      }
    },
    "qwen-vl-plus": {
      "displayName": "Qwen-VL Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-08-15",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.115,
        "outputPerMillionTokens": 0.287
      }
    },
    "qwen2-5-14b-instruct": {
      "displayName": "Qwen2.5 14B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.431
      }
    },
    "qwen2-5-32b-instruct": {
      "displayName": "Qwen2.5 32B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.861
      }
    },
    "qwen2-5-72b-instruct": {
      "displayName": "Qwen2.5 72B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 1.721
      }
    },
    "qwen2-5-7b-instruct": {
      "displayName": "Qwen2.5 7B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.072,
        "outputPerMillionTokens": 0.144
      }
    },
    "qwen2-5-coder-32b-instruct": {
      "displayName": "Qwen2.5-Coder 32B Instruct",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.861
      }
    },
    "qwen2-5-coder-7b-instruct": {
      "displayName": "Qwen2.5-Coder 7B Instruct",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.287
      }
    },
    "qwen2-5-math-72b-instruct": {
      "displayName": "Qwen2.5-Math 72B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 4096,
      "maxOutputTokens": 3072,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.574,
        "outputPerMillionTokens": 1.721
      }
    },
    "qwen2-5-math-7b-instruct": {
      "displayName": "Qwen2.5-Math 7B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 4096,
      "maxOutputTokens": 3072,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.287
      }
    },
    "qwen2-5-omni-7b": {
      "displayName": "Qwen2.5-Omni 7B",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 32768,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.087,
        "outputPerMillionTokens": 0.345
      }
    },
    "qwen2-5-vl-72b-instruct": {
      "displayName": "Qwen2.5-VL 72B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.294,
        "outputPerMillionTokens": 6.881
      }
    },
    "qwen2-5-vl-7b-instruct": {
      "displayName": "Qwen2.5-VL 7B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.717
      }
    },
    "qwen3-14b": {
      "displayName": "Qwen3 14B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.574
      }
    },
    "qwen3-235b-a22b": {
      "displayName": "Qwen3 235B-A22B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 1.147
      }
    },
    "qwen3-32b": {
      "displayName": "Qwen3 32B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 1.147
      }
    },
    "qwen3-8b": {
      "displayName": "Qwen3 8B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.072,
        "outputPerMillionTokens": 0.287
      }
    },
    "qwen3-asr-flash": {
      "displayName": "Qwen3-ASR Flash",
      "description": "Speech transcription model for accurate audio-to-text and captioning workflows",
      "contextWindow": 53248,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-08",
      "modalities": {
        "input": [
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.032,
        "outputPerMillionTokens": 0.032
      }
    },
    "qwen3-coder-30b-a3b-instruct": {
      "displayName": "Qwen3-Coder 30B-A3B Instruct",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.216,
        "outputPerMillionTokens": 0.861
      }
    },
    "qwen3-coder-480b-a35b-instruct": {
      "displayName": "Qwen3-Coder 480B-A35B Instruct",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.861,
        "outputPerMillionTokens": 3.441
      }
    },
    "qwen3-coder-flash": {
      "displayName": "Qwen3 Coder Flash",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.574
      }
    },
    "qwen3-coder-plus": {
      "displayName": "Qwen3 Coder Plus",
      "description": "Hosted Qwen coder for software agents, repo edits, and long-context code",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 5
      }
    },
    "qwen3-max": {
      "displayName": "Qwen3 Max",
      "description": "Flagship Qwen model for complex reasoning, coding, and agentic workflows",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.861,
        "outputPerMillionTokens": 3.441
      }
    },
    "qwen3-next-80b-a3b-instruct": {
      "displayName": "Qwen3-Next 80B-A3B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 0.574
      }
    },
    "qwen3-next-80b-a3b-thinking": {
      "displayName": "Qwen3-Next 80B-A3B (Thinking)",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.144,
        "outputPerMillionTokens": 1.434
      }
    },
    "qwen3-omni-flash": {
      "displayName": "Qwen3-Omni Flash",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 65536,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.058,
        "outputPerMillionTokens": 0.23
      }
    },
    "qwen3-omni-flash-realtime": {
      "displayName": "Qwen3-Omni Flash Realtime",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 65536,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.23,
        "outputPerMillionTokens": 0.918
      }
    },
    "qwen3-vl-235b-a22b": {
      "displayName": "Qwen3-VL 235B-A22B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.286705,
        "outputPerMillionTokens": 1.14682
      }
    },
    "qwen3-vl-30b-a3b": {
      "displayName": "Qwen3-VL 30B-A3B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.108,
        "outputPerMillionTokens": 0.431
      }
    },
    "qwen3-vl-plus": {
      "displayName": "Qwen3-VL Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.143353,
        "outputPerMillionTokens": 1.433525
      }
    },
    "qwen3.5-397b-a17b": {
      "displayName": "Qwen3.5 397B-A17B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-02-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.172,
        "outputPerMillionTokens": 1.032
      }
    },
    "qwen3.5-flash": {
      "displayName": "Qwen3.5 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.172,
        "outputPerMillionTokens": 1.72
      }
    },
    "qwen3.5-plus": {
      "displayName": "Qwen3.5 Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-02-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.573,
        "outputPerMillionTokens": 3.44
      }
    },
    "qwen3.6-flash": {
      "displayName": "Qwen3.6 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1875,
        "outputPerMillionTokens": 1.125,
        "cacheWritePerMillionTokens": 0.234375
      }
    },
    "qwen3.6-max-preview": {
      "displayName": "Qwen3.6 Max Preview",
      "description": "Flagship Qwen model for complex reasoning, coding, and agentic workflows",
      "contextWindow": 245800,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.32,
        "outputPerMillionTokens": 7.9,
        "cacheReadPerMillionTokens": 0.132
      }
    },
    "qwen3.6-plus": {
      "displayName": "Qwen3.6 Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.05,
        "cacheWritePerMillionTokens": 0.625
      }
    },
    "qwen3.7-flash": {
      "displayName": "Qwen3.7 Flash",
      "description": "Lightweight multimodal Qwen model for high-throughput text, image, and video tasks",
      "contextWindow": 1000000,
      "maxInputTokens": 991000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-07-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.02962,
        "outputPerMillionTokens": 0.1185,
        "cacheReadPerMillionTokens": 0.002962,
        "cacheWritePerMillionTokens": 0.03703
      }
    },
    "qwen3.7-max": {
      "displayName": "Qwen3.7 Max",
      "description": "Qwen frontier model tuned for agent frameworks, coding assistants, and long tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-05-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 7.5,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 3.125
      }
    },
    "qwen3.7-plus": {
      "displayName": "Qwen3.7 Plus",
      "description": "Multimodal Qwen workhorse for long-context agents, visual inputs, and coding",
      "contextWindow": 1000000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-06-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.05,
        "cacheWritePerMillionTokens": 0.625
      }
    },
    "qwen3.8-flash": {
      "displayName": "Qwen3.8 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.11875,
        "outputPerMillionTokens": 0.40073,
        "cacheReadPerMillionTokens": 0.01187,
        "cacheWritePerMillionTokens": 0.14844
      }
    },
    "qwen3.8-max": {
      "displayName": "Qwen3.8 Max",
      "description": "2.4-trillion-parameter MoE flagship for coding, professional work, multimodal understanding, and long-horizon agentic workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-03",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.77744,
        "outputPerMillionTokens": 5.33231,
        "cacheReadPerMillionTokens": 0.22218,
        "cacheWritePerMillionTokens": 2.22179
      }
    },
    "qwq-32b": {
      "displayName": "QwQ 32B",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.287,
        "outputPerMillionTokens": 0.861
      }
    },
    "qwq-plus": {
      "displayName": "QwQ Plus",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-03-05",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.23,
        "outputPerMillionTokens": 0.574
      }
    },
    "siliconflow/deepseek-r1-0528": {
      "displayName": "siliconflow/deepseek-r1-0528",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 163840,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-11-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 2.18
      }
    },
    "siliconflow/deepseek-v3-0324": {
      "displayName": "siliconflow/deepseek-v3-0324",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 163840,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-11-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1
      }
    },
    "siliconflow/deepseek-v3.1-terminus": {
      "displayName": "siliconflow/deepseek-v3.1-terminus",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-11-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.27,
        "outputPerMillionTokens": 1
      }
    },
    "siliconflow/deepseek-v3.2": {
      "displayName": "siliconflow/deepseek-v3.2",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-03",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.27,
        "outputPerMillionTokens": 0.42
      }
    },
    "tongyi-intent-detect-v3": {
      "displayName": "Tongyi Intent Detect V3",
      "description": "General-purpose chat model for instruction following, writing, and analysis",
      "contextWindow": 8192,
      "maxOutputTokens": 1024,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.058,
        "outputPerMillionTokens": 0.144
      }
    }
  },
  "qwen-international": {
    "deepseek-v4-flash-0731": {
      "displayName": "DeepSeek V4 Flash 0731",
      "description": "Official DeepSeek V4 Flash release with enhanced agentic capabilities and integrated DSpark speculative decoding",
      "contextWindow": 1000000,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-07-31",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.28,
        "cacheWritePerMillionTokens": 0
      }
    },
    "qvq-max": {
      "displayName": "QVQ Max",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-03-25",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.2,
        "outputPerMillionTokens": 4.8
      }
    },
    "qwen-flash": {
      "displayName": "Qwen Flash",
      "description": "Efficient Qwen model for fast chat, extraction, and high-volume workloads",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.4
      }
    },
    "qwen-max": {
      "displayName": "Qwen Max",
      "description": "Flagship Qwen model for complex reasoning, coding, and agentic workflows",
      "contextWindow": 32768,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.6,
        "outputPerMillionTokens": 6.4
      }
    },
    "qwen-mt-plus": {
      "displayName": "Qwen-MT Plus",
      "description": "Translation model for multilingual conversion, localization, and cross-language workflows",
      "contextWindow": 16384,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.46,
        "outputPerMillionTokens": 7.37
      }
    },
    "qwen-mt-turbo": {
      "displayName": "Qwen-MT Turbo",
      "description": "Translation model for multilingual conversion, localization, and cross-language workflows",
      "contextWindow": 16384,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.16,
        "outputPerMillionTokens": 0.49
      }
    },
    "qwen-omni-turbo": {
      "displayName": "Qwen-Omni Turbo",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 32768,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-03-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.07,
        "outputPerMillionTokens": 0.27
      }
    },
    "qwen-omni-turbo-realtime": {
      "displayName": "Qwen-Omni Turbo Realtime",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 32768,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-05-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.27,
        "outputPerMillionTokens": 1.07
      }
    },
    "qwen-plus": {
      "displayName": "Qwen Plus",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 1.2
      }
    },
    "qwen-plus-character-ja": {
      "displayName": "Qwen Plus Character (Japanese)",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 8192,
      "maxOutputTokens": 512,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 1.4
      }
    },
    "qwen-turbo": {
      "displayName": "Qwen Turbo",
      "description": "Efficient Qwen model for fast chat, extraction, and high-volume workloads",
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-04-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.2
      }
    },
    "qwen-vl-max": {
      "displayName": "Qwen-VL Max",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-08-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 3.2
      }
    },
    "qwen-vl-ocr": {
      "displayName": "Qwen-VL OCR",
      "description": "OCR model for extracting structured text from documents and screenshots",
      "contextWindow": 34096,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-04-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.72,
        "outputPerMillionTokens": 0.72
      }
    },
    "qwen-vl-plus": {
      "displayName": "Qwen-VL Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-08-15",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.21,
        "outputPerMillionTokens": 0.63
      }
    },
    "qwen2-5-14b-instruct": {
      "displayName": "Qwen2.5 14B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.35,
        "outputPerMillionTokens": 1.4
      }
    },
    "qwen2-5-32b-instruct": {
      "displayName": "Qwen2.5 32B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 2.8
      }
    },
    "qwen2-5-72b-instruct": {
      "displayName": "Qwen2.5 72B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 5.6
      }
    },
    "qwen2-5-7b-instruct": {
      "displayName": "Qwen2.5 7B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.175,
        "outputPerMillionTokens": 0.7
      }
    },
    "qwen2-5-omni-7b": {
      "displayName": "Qwen2.5-Omni 7B",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 32768,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.4
      }
    },
    "qwen2-5-vl-72b-instruct": {
      "displayName": "Qwen2.5-VL 72B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.8,
        "outputPerMillionTokens": 8.4
      }
    },
    "qwen2-5-vl-7b-instruct": {
      "displayName": "Qwen2.5-VL 7B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2024-09",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.35,
        "outputPerMillionTokens": 1.05
      }
    },
    "qwen3-14b": {
      "displayName": "Qwen3 14B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.35,
        "outputPerMillionTokens": 1.4
      }
    },
    "qwen3-235b-a22b": {
      "displayName": "Qwen3 235B-A22B",
      "description": "Large open Qwen MoE for multilingual reasoning, coding, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 2.8
      }
    },
    "qwen3-32b": {
      "displayName": "Qwen3 32B",
      "description": "Dense open Qwen model for self-hosted chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 2.8
      }
    },
    "qwen3-8b": {
      "displayName": "Qwen3 8B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.18,
        "outputPerMillionTokens": 0.7
      }
    },
    "qwen3-asr-flash": {
      "displayName": "Qwen3-ASR Flash",
      "description": "Speech transcription model for accurate audio-to-text and captioning workflows",
      "contextWindow": 53248,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-08",
      "modalities": {
        "input": [
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.035,
        "outputPerMillionTokens": 0.035
      }
    },
    "qwen3-coder-30b-a3b-instruct": {
      "displayName": "Qwen3-Coder 30B-A3B Instruct",
      "description": "Smaller Qwen coder for efficient local agents and repo-level fixes",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.45,
        "outputPerMillionTokens": 2.25
      }
    },
    "qwen3-coder-480b-a35b-instruct": {
      "displayName": "Qwen3-Coder 480B-A35B Instruct",
      "description": "Open Qwen coding heavyweight for repository reasoning and agentic engineering",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.5,
        "outputPerMillionTokens": 7.5
      }
    },
    "qwen3-coder-flash": {
      "displayName": "Qwen3 Coder Flash",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.5
      }
    },
    "qwen3-coder-plus": {
      "displayName": "Qwen3 Coder Plus",
      "description": "Hosted Qwen coder for software agents, repo edits, and long-context code",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 5
      }
    },
    "qwen3-livetranslate-flash-realtime": {
      "displayName": "Qwen3-LiveTranslate Flash Realtime",
      "description": "Speech generation model for controllable voice, narration, and audio delivery",
      "contextWindow": 53248,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-22",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 10
      }
    },
    "qwen3-max": {
      "displayName": "Qwen3 Max",
      "description": "Flagship Qwen3 model for coding agents, complex reasoning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.2,
        "outputPerMillionTokens": 6
      }
    },
    "qwen3-next-80b-a3b-instruct": {
      "displayName": "Qwen3-Next 80B-A3B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 2
      }
    },
    "qwen3-next-80b-a3b-thinking": {
      "displayName": "Qwen3-Next 80B-A3B (Thinking)",
      "description": "Efficient Qwen thinking model for local reasoning, math, and coding agents",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 6
      }
    },
    "qwen3-omni-flash": {
      "displayName": "Qwen3-Omni Flash",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 65536,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.43,
        "outputPerMillionTokens": 1.66
      }
    },
    "qwen3-omni-flash-realtime": {
      "displayName": "Qwen3-Omni Flash Realtime",
      "description": "Qwen omni model for text, vision, audio, and multimodal agent tasks",
      "contextWindow": 65536,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-09-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.52,
        "outputPerMillionTokens": 1.99
      }
    },
    "qwen3-vl-235b-a22b": {
      "displayName": "Qwen3-VL 235B-A22B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 2.8
      }
    },
    "qwen3-vl-30b-a3b": {
      "displayName": "Qwen3-VL 30B-A3B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.8
      }
    },
    "qwen3-vl-plus": {
      "displayName": "Qwen3-VL Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.6
      }
    },
    "qwen3.5-122b-a10b": {
      "displayName": "Qwen3.5 122B-A10B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 3.2
      }
    },
    "qwen3.5-27b": {
      "displayName": "Qwen3.5 27B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.4
      }
    },
    "qwen3.5-35b-a3b": {
      "displayName": "Qwen3.5 35B-A3B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 2
      }
    },
    "qwen3.5-397b-a17b": {
      "displayName": "Qwen3.5 397B-A17B",
      "description": "Large open Qwen multimodal MoE for visual agents and long technical tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 3.6
      }
    },
    "qwen3.5-plus": {
      "displayName": "Qwen3.5 Plus",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-02-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 2.4
      }
    },
    "qwen3.6-27b": {
      "displayName": "Qwen3.6 27B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-22",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 3.6
      }
    },
    "qwen3.6-35b-a3b": {
      "displayName": "Qwen3.6 35B-A3B",
      "description": "Open multimodal Qwen MoE for local agents that need vision, audio, and code",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.248,
        "outputPerMillionTokens": 1.485
      }
    },
    "qwen3.6-flash": {
      "displayName": "Qwen3.6 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1875,
        "outputPerMillionTokens": 1.125,
        "cacheWritePerMillionTokens": 0.234375
      }
    },
    "qwen3.6-max-preview": {
      "displayName": "Qwen3.6 Max Preview",
      "description": "Flagship Qwen model for complex reasoning, coding, and agentic workflows",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-04-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.3,
        "outputPerMillionTokens": 7.8,
        "cacheReadPerMillionTokens": 0.13,
        "cacheWritePerMillionTokens": 1.625
      }
    },
    "qwen3.6-plus": {
      "displayName": "Qwen3.6 Plus",
      "description": "Earlier Qwen multimodal workhorse for million-token agent and document tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.05,
        "cacheWritePerMillionTokens": 0.625
      }
    },
    "qwen3.7-max": {
      "displayName": "Qwen3.7 Max",
      "description": "Qwen frontier model tuned for agent frameworks, coding assistants, and long tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-05-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 7.5,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 3.125
      }
    },
    "qwen3.7-plus": {
      "displayName": "Qwen3.7 Plus",
      "description": "Multimodal Qwen workhorse for long-context agents, visual inputs, and coding",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-06-04",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.05,
        "cacheWritePerMillionTokens": 0.625
      }
    },
    "qwen3.8-flash": {
      "displayName": "Qwen3.8 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.47,
        "cacheReadPerMillionTokens": 0.016,
        "cacheWritePerMillionTokens": 0.2
      }
    },
    "qwen3.8-max": {
      "displayName": "Qwen3.8 Max",
      "description": "2.4-trillion-parameter MoE flagship for coding, professional work, multimodal understanding, and long-horizon agentic workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-03",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.25,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "qwq-plus": {
      "displayName": "QwQ Plus",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "lastUpdated": "2025-03-05",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 2.4
      }
    }
  },
  "zai": {
    "glm-4.5": {
      "displayName": "GLM-4.5",
      "description": "Hybrid-reasoning GLM release that made the 4.5 line broadly useful",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.5-air": {
      "displayName": "GLM-4.5-Air",
      "description": "Lighter GLM-4.5 variant for fast coding assistance and cheaper agents",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.1,
        "cacheReadPerMillionTokens": 0.03,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.5-flash": {
      "displayName": "GLM-4.5-Flash",
      "description": "Efficient GLM model for fast reasoning, coding, and agent workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.5v": {
      "displayName": "GLM-4.5V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 64000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-08-11",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 1.8
      }
    },
    "glm-4.6": {
      "displayName": "GLM-4.6",
      "description": "Late GLM-4 workhorse for coding agents, reasoning, and structured tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09-30",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.6v": {
      "displayName": "GLM-4.6V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 128000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 0.9
      }
    },
    "glm-4.7": {
      "displayName": "GLM-4.7",
      "description": "Mature GLM model for dependable coding, reasoning, and structured agent tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.7-flash": {
      "displayName": "GLM-4.7-Flash",
      "description": "Budget GLM lane for fast coding help, routing, and everyday automation",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.7-flashx": {
      "displayName": "GLM-4.7-FlashX",
      "description": "Efficient GLM model for fast reasoning, coding, and agent workflows",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.07,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.01,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5": {
      "displayName": "GLM-5",
      "description": "General GLM flagship for coding, analysis, and tool-heavy engineering workflows",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-02-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 3.2,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5-turbo": {
      "displayName": "GLM-5-Turbo",
      "description": "Faster GLM-5 lane for coding agents that need lower latency",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.2,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.24,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.1": {
      "displayName": "GLM-5.1",
      "description": "Strong GLM coding model for agentic engineering, terminals, and repository generation",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3": {
      "displayName": "GLM-5.3",
      "description": "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3-flash": {
      "displayName": "GLM-5.3-Flash",
      "description": "Native multimodal GLM model for efficient coding and long-horizon agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.25,
        "cacheReadPerMillionTokens": 0.015,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5v-turbo": {
      "displayName": "GLM-5V-Turbo",
      "description": "Fast GLM vision model for screenshots, documents, and multimodal agent tasks",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-04-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.2,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.24,
        "cacheWritePerMillionTokens": 0
      }
    }
  },
  "zai-coding-plan": {
    "glm-4.7": {
      "displayName": "GLM-4.7",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5-turbo": {
      "displayName": "GLM-5-Turbo",
      "description": "Efficient GLM model for fast reasoning, coding, and agent workflows",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.2-highspeed": {
      "displayName": "GLM-5.2 Highspeed",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3": {
      "displayName": "GLM-5.3",
      "description": "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3-flash": {
      "displayName": "GLM-5.3-Flash",
      "description": "Native multimodal GLM model for efficient coding and long-horizon agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3-highspeed": {
      "displayName": "GLM-5.3 Highspeed",
      "description": "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    }
  },
  "zhipu": {
    "glm-4.5": {
      "displayName": "GLM-4.5",
      "description": "Hybrid-reasoning GLM release that made the 4.5 line broadly useful",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.5-air": {
      "displayName": "GLM-4.5-Air",
      "description": "Lighter GLM-4.5 variant for fast coding assistance and cheaper agents",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.1,
        "cacheReadPerMillionTokens": 0.03,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.5-flash": {
      "displayName": "GLM-4.5-Flash",
      "description": "Efficient GLM model for fast reasoning, coding, and agent workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.5v": {
      "displayName": "GLM-4.5V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 64000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-08-11",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 1.8
      }
    },
    "glm-4.6": {
      "displayName": "GLM-4.6",
      "description": "Late GLM-4 workhorse for coding agents, reasoning, and structured tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-09-30",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.6v": {
      "displayName": "GLM-4.6V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 128000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 0.9
      }
    },
    "glm-4.7": {
      "displayName": "GLM-4.7",
      "description": "Mature GLM model for dependable coding, reasoning, and structured agent tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.7-flash": {
      "displayName": "GLM-4.7-Flash",
      "description": "Budget GLM lane for fast coding help, routing, and everyday automation",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-4.7-flashx": {
      "displayName": "GLM-4.7-FlashX",
      "description": "Efficient GLM model for fast reasoning, coding, and agent workflows",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.07,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.01,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5": {
      "displayName": "GLM-5",
      "description": "General GLM flagship for coding, analysis, and tool-heavy engineering workflows",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-02-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 3.2,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.1": {
      "displayName": "GLM-5.1",
      "description": "Strong GLM coding model for agentic engineering, terminals, and repository generation",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3": {
      "displayName": "GLM-5.3",
      "description": "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3-flash": {
      "displayName": "GLM-5.3-Flash",
      "description": "Native multimodal GLM model for efficient coding and long-horizon agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.25,
        "cacheReadPerMillionTokens": 0.015,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5v-turbo": {
      "displayName": "GLM-5V-Turbo",
      "description": "Fast GLM vision model for screenshots, documents, and multimodal agent tasks",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-04-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 22,
        "cacheReadPerMillionTokens": 1.2,
        "cacheWritePerMillionTokens": 0
      }
    }
  },
  "zhipu-coding-plan": {
    "glm-4.6v": {
      "displayName": "GLM-4.6V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 128000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 0.9
      }
    },
    "glm-4.7": {
      "displayName": "GLM-4.7",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "lastUpdated": "2025-12-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5-turbo": {
      "displayName": "GLM-5-Turbo",
      "description": "Efficient GLM model for fast reasoning, coding, and agent workflows",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.1": {
      "displayName": "GLM-5.1",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.2-highspeed": {
      "displayName": "GLM-5.2 Highspeed",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3": {
      "displayName": "GLM-5.3",
      "description": "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3-flash": {
      "displayName": "GLM-5.3-Flash",
      "description": "Native multimodal GLM model for efficient coding and long-horizon agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5.3-highspeed": {
      "displayName": "GLM-5.3 Highspeed",
      "description": "Flagship GLM model for long-horizon coding, agents, and complex project delivery",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    },
    "glm-5v-turbo": {
      "displayName": "GLM-5V-Turbo",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 200000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "lastUpdated": "2026-04-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0,
        "cacheReadPerMillionTokens": 0,
        "cacheWritePerMillionTokens": 0
      }
    }
  },
  "openrouter": {
    "~anthropic/claude-fable-latest": {
      "displayName": "Claude Fable Latest",
      "description": "Claude model for creative writing, analysis, and controlled agent workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 0.25,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "~anthropic/claude-haiku-latest": {
      "displayName": "Claude Haiku Latest",
      "description": "Fast Claude model for responsive assistance, classification, and lightweight agents",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 5,
        "cacheReadPerMillionTokens": 0.1,
        "cacheWritePerMillionTokens": 1.25
      }
    },
    "~anthropic/claude-opus-latest": {
      "displayName": "Claude Opus Latest",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "~anthropic/claude-sonnet-latest": {
      "displayName": "Claude Sonnet Latest",
      "description": "Balanced Claude model for coding, analysis, agent workflows, and cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01-31",
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "~deepseek/deepseek-v4-flash-latest": {
      "displayName": "DeepSeek V4 Flash Latest",
      "description": "Fast DeepSeek model for efficient chat, coding help, and agent loops",
      "contextWindow": 1310720,
      "maxOutputTokens": 393216,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.03,
        "outputPerMillionTokens": 0.07,
        "cacheReadPerMillionTokens": 0.003
      }
    },
    "~google/gemini-flash-latest": {
      "displayName": "Gemini Flash Latest",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075,
        "cacheWritePerMillionTokens": 0.041667
      }
    },
    "~google/gemini-pro-latest": {
      "displayName": "Gemini Pro Latest",
      "description": "Advanced Gemini model for complex reasoning, coding, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "~moonshotai/kimi-latest": {
      "displayName": "Kimi Latest",
      "description": "Kimi multimodal agent model for visual understanding, coding, and planning",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.125,
        "outputPerMillionTokens": 11.9,
        "cacheReadPerMillionTokens": 0.2465
      }
    },
    "~openai/gpt-astra-latest": {
      "displayName": "GPT Astra Latest",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-11",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 1,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "~openai/gpt-luna-latest": {
      "displayName": "GPT Luna Latest",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-09-11",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.02,
        "cacheWritePerMillionTokens": 0.25
      }
    },
    "~openai/gpt-mini-latest": {
      "displayName": "GPT Mini Latest",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 400000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 4.5,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "~openai/gpt-sol-latest": {
      "displayName": "GPT Sol Latest",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-09-11",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "~openai/gpt-terra-latest": {
      "displayName": "GPT Terra Latest",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-09-11",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "~x-ai/grok-latest": {
      "displayName": "Grok Latest",
      "description": "Grok model for agentic tool use, reasoning, coding, and live assistance",
      "contextWindow": 500000,
      "maxOutputTokens": 450000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "~z-ai/glm-flash-latest": {
      "displayName": "GLM Flash Latest",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 1310720,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.25,
        "cacheReadPerMillionTokens": 0.015
      }
    },
    "~z-ai/glm-latest": {
      "displayName": "GLM Latest",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 1310720,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8727,
        "outputPerMillionTokens": 3.36,
        "cacheReadPerMillionTokens": 0.1639
      }
    },
    "aion-labs/aion-2.0": {
      "displayName": "Aion-2.0",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 1.6,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "aion-labs/aion-3.0": {
      "displayName": "Aion-3.0",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.75
      }
    },
    "aion-labs/aion-3.0-mini": {
      "displayName": "Aion-3.0-Mini",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 1.4,
        "cacheReadPerMillionTokens": 0.18
      }
    },
    "aion-labs/aion-rp-llama-3.1-8b": {
      "displayName": "Aion-RP 1.0 (8B)",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 32768,
      "maxOutputTokens": 29491,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": false,
      "lastUpdated": "2025-02-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 1.6
      }
    },
    "amazon/nova-2-lite-v1": {
      "displayName": "Nova 2 Lite",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 1000000,
      "maxOutputTokens": 65535,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-12-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5
      }
    },
    "amazon/nova-lite-v1": {
      "displayName": "Nova Lite 1.0",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 300000,
      "maxOutputTokens": 5120,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-10-31",
      "structuredOutput": false,
      "lastUpdated": "2024-12-05",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06,
        "outputPerMillionTokens": 0.24
      }
    },
    "amazon/nova-micro-v1": {
      "displayName": "Nova Micro 1.0",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 128000,
      "maxOutputTokens": 5120,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-10-31",
      "structuredOutput": false,
      "lastUpdated": "2024-12-05",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.035,
        "outputPerMillionTokens": 0.14
      }
    },
    "amazon/nova-premier-v1": {
      "displayName": "Nova Premier 1.0",
      "description": "Flagship model for demanding analysis, coding, and production agent workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 32000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-10-31",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 12.5,
        "cacheReadPerMillionTokens": 0.625
      }
    },
    "amazon/nova-pro-v1": {
      "displayName": "Nova Pro 1.0",
      "description": "Flagship model for demanding analysis, coding, and production agent workflows",
      "contextWindow": 300000,
      "maxOutputTokens": 5120,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-10-31",
      "structuredOutput": false,
      "lastUpdated": "2024-12-05",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 3.2
      }
    },
    "anthracite-org/magnum-v4-72b": {
      "displayName": "Magnum v4 72B",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 32768,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2024-10-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 5
      }
    },
    "anthropic/claude-3-haiku": {
      "displayName": "Claude 3 Haiku",
      "description": "Fast Claude model for responsive assistance, classification, and lightweight agents",
      "contextWindow": 200000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-08-31",
      "structuredOutput": false,
      "lastUpdated": "2024-03-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1.25,
        "cacheReadPerMillionTokens": 0.03,
        "cacheWritePerMillionTokens": 0.3
      }
    },
    "anthropic/claude-fable-5": {
      "displayName": "Claude Fable 5",
      "description": "Claude model for creative writing, analysis, and controlled agent workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01-31",
      "structuredOutput": true,
      "lastUpdated": "2026-06-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 1,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "anthropic/claude-fable-5.1": {
      "displayName": "Claude Fable 5.1",
      "description": "Claude model for creative writing, analysis, and controlled agent workflows",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-06",
      "structuredOutput": true,
      "lastUpdated": "2026-09-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 0.25,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "anthropic/claude-haiku-4.5": {
      "displayName": "Claude Haiku 4.5 (latest)",
      "description": "Fast Claude lane for lightweight agents, office tasks, and responsive chat",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-02-28",
      "structuredOutput": true,
      "lastUpdated": "2025-10-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 5,
        "cacheReadPerMillionTokens": 0.1,
        "cacheWritePerMillionTokens": 1.25
      }
    },
    "anthropic/claude-opus-4": {
      "displayName": "Claude Opus 4",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 200000,
      "maxOutputTokens": 32000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01-31",
      "structuredOutput": false,
      "lastUpdated": "2025-05-22",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 15,
        "outputPerMillionTokens": 75,
        "cacheReadPerMillionTokens": 1.5,
        "cacheWritePerMillionTokens": 18.75
      }
    },
    "anthropic/claude-opus-4.1": {
      "displayName": "Claude Opus 4.1 (latest)",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 200000,
      "maxOutputTokens": 32000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": false,
      "lastUpdated": "2025-08-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 15,
        "outputPerMillionTokens": 75,
        "cacheReadPerMillionTokens": 1.5,
        "cacheWritePerMillionTokens": 18.75
      }
    },
    "anthropic/claude-opus-4.5": {
      "displayName": "Claude Opus 4.5 (latest)",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2025-11-24",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "anthropic/claude-opus-4.6": {
      "displayName": "Claude Opus 4.6",
      "description": "High-end Claude for difficult coding, planning, and slower expert reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "anthropic/claude-opus-4.7": {
      "displayName": "Claude Opus 4.7",
      "description": "Stronger Opus tier for advanced software work and high-stakes reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01-31",
      "structuredOutput": true,
      "lastUpdated": "2026-04-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "anthropic/claude-opus-4.8": {
      "displayName": "Claude Opus 4.8",
      "description": "Top Claude Opus tier for the hardest reasoning, coding, and long-horizon agents",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "anthropic/claude-opus-5": {
      "displayName": "Claude Opus 5",
      "description": "Flagship Claude model for deep reasoning, coding, and long-horizon agents",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-05",
      "structuredOutput": true,
      "lastUpdated": "2026-07-24",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 25,
        "cacheReadPerMillionTokens": 0.5,
        "cacheWritePerMillionTokens": 6.25
      }
    },
    "anthropic/claude-sonnet-4": {
      "displayName": "Claude Sonnet 4",
      "description": "Balanced Claude model for coding, analysis, agent workflows, and cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01-31",
      "structuredOutput": false,
      "lastUpdated": "2025-05-22",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3,
        "cacheWritePerMillionTokens": 3.75
      }
    },
    "anthropic/claude-sonnet-4.5": {
      "displayName": "Claude Sonnet 4.5 (latest)",
      "description": "Balanced Claude model for coding, analysis, agent workflows, and cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-07-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-29",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3,
        "cacheWritePerMillionTokens": 3.75
      }
    },
    "anthropic/claude-sonnet-4.6": {
      "displayName": "Claude Sonnet 4.6",
      "description": "Claude workhorse for coding agents, careful analysis, and production cost control",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.3,
        "cacheWritePerMillionTokens": 3.75
      }
    },
    "anthropic/claude-sonnet-5": {
      "displayName": "Claude Sonnet 5",
      "description": "Everyday Claude agent model for coding, planning, browsing, and general work",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-01-31",
      "structuredOutput": true,
      "lastUpdated": "2026-06-30",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "arcee-ai/trinity-large-thinking": {
      "displayName": "Trinity Large Thinking",
      "description": "Reasoning-optimized 398B MoE agent model with extended thinking for long-horizon and multi-turn tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 80000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 0.8,
        "cacheReadPerMillionTokens": 0.06
      }
    },
    "baidu/ernie-4.5-vl-424b-a47b": {
      "displayName": "ERNIE 4.5 VL 424B A47B ",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 123000,
      "maxOutputTokens": 16000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": false,
      "lastUpdated": "2025-06-30",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.42,
        "outputPerMillionTokens": 1.25
      }
    },
    "bytedance-seed/seed-1.6": {
      "displayName": "Seed 1.6",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-23",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 2
      }
    },
    "bytedance-seed/seed-1.6-flash": {
      "displayName": "Seed 1.6 Flash",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-23",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.3
      }
    },
    "bytedance-seed/seed-2-1-turbo": {
      "displayName": "Seed 2.1 Turbo",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 2.5
      }
    },
    "bytedance-seed/seed-2.0-code": {
      "displayName": "Seed 2.0 Code",
      "description": "Coding model for repository understanding, refactors, and agentic engineering tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-02-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3
      }
    },
    "bytedance-seed/seed-2.0-lite": {
      "displayName": "Seed 2.0 Lite",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-02-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 2
      }
    },
    "bytedance-seed/seed-2.0-mini": {
      "displayName": "Seed 2.0 Mini",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-02-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.4
      }
    },
    "bytedance/ui-tars-1.5-7b": {
      "displayName": "UI-TARS 7B ",
      "description": "Multimodal model for analyzing text, images, documents, and rich media",
      "contextWindow": 128000,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01-31",
      "structuredOutput": true,
      "lastUpdated": "2025-07-22",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.2,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "cognitivecomputations/dolphin-mistral-24b-venice-edition": {
      "displayName": "Uncensored",
      "description": "Mistral model for multilingual chat, reasoning, and tool-assisted workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04-30",
      "structuredOutput": false,
      "lastUpdated": "2025-07-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.9
      }
    },
    "cohere/command-a": {
      "displayName": "Command A",
      "description": "Cohere command model for multilingual enterprise agents, tools, and chat",
      "contextWindow": 256000,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-03-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10
      }
    },
    "cohere/command-r-08-2024": {
      "displayName": "Command R",
      "description": "Cohere retrieval model for long-context chat and enterprise RAG workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 4000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-01",
      "structuredOutput": true,
      "lastUpdated": "2024-08-30",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6
      }
    },
    "cohere/command-r-plus-08-2024": {
      "displayName": "Command R+",
      "description": "Cohere's RAG workhorse for long-context enterprise search and tool use",
      "contextWindow": 128000,
      "maxOutputTokens": 4000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-01",
      "structuredOutput": true,
      "lastUpdated": "2024-08-30",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10
      }
    },
    "cohere/command-r7b-12-2024": {
      "displayName": "Command R7B",
      "description": "Cohere retrieval model for long-context chat and enterprise RAG workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 4000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-01",
      "structuredOutput": true,
      "lastUpdated": "2024-12-02",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.0375,
        "outputPerMillionTokens": 0.15
      }
    },
    "cohere/north-mini-code:free": {
      "displayName": "North Mini Code (free)",
      "description": "Cohere coding model for practical software engineering and agentic edits",
      "contextWindow": 256000,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-06-17",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "deepseek/deepseek-chat": {
      "displayName": "DeepSeek Chat",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 16000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-09",
      "structuredOutput": true,
      "lastUpdated": "2026-02-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2574,
        "outputPerMillionTokens": 1.0287
      }
    },
    "deepseek/deepseek-chat-v3-0324": {
      "displayName": "DeepSeek V3 0324",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 147456,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-07-31",
      "structuredOutput": true,
      "lastUpdated": "2025-03-24",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1
      }
    },
    "deepseek/deepseek-chat-v3.1": {
      "displayName": "DeepSeek V3.1",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-08-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 0.95,
        "cacheReadPerMillionTokens": 0.13
      }
    },
    "deepseek/deepseek-r1": {
      "displayName": "DeepSeek-R1",
      "description": "Classic open reasoning model for transparent math, coding, and deliberate problem solving",
      "contextWindow": 64000,
      "maxOutputTokens": 16000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-07",
      "structuredOutput": true,
      "lastUpdated": "2025-05-29",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 2.5
      }
    },
    "deepseek/deepseek-r1-0528": {
      "displayName": "R1 0528",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 163840,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-05-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 2.15,
        "cacheReadPerMillionTokens": 0.35
      }
    },
    "deepseek/deepseek-r1-distill-llama-70b": {
      "displayName": "R1 Distill Llama 70B",
      "description": "DeepSeek reasoning model for multi-step analysis, math, coding, and tools",
      "contextWindow": 8192,
      "maxOutputTokens": 7372,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-07-31",
      "structuredOutput": false,
      "lastUpdated": "2025-01-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 0.8
      }
    },
    "deepseek/deepseek-v3.1-terminus": {
      "displayName": "DeepSeek V3.1 Terminus",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.27,
        "outputPerMillionTokens": 1,
        "cacheReadPerMillionTokens": 0.135
      }
    },
    "deepseek/deepseek-v3.2": {
      "displayName": "DeepSeek V3.2",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-07",
      "structuredOutput": true,
      "lastUpdated": "2025-12-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.269,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.1345
      }
    },
    "deepseek/deepseek-v3.2-exp": {
      "displayName": "DeepSeek V3.2 Exp",
      "description": "DeepSeek chat model for instruction following, coding, and analysis",
      "contextWindow": 163840,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-07-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-29",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.27,
        "outputPerMillionTokens": 0.41
      }
    },
    "deepseek/deepseek-v4-flash": {
      "displayName": "DeepSeek V4 Flash",
      "description": "Fast DeepSeek V4 lane for economical reasoning, coding, and long-context work",
      "contextWindow": 1048576,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-04-24",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06678,
        "outputPerMillionTokens": 0.13356,
        "cacheReadPerMillionTokens": 0.013356
      }
    },
    "deepseek/deepseek-v4-flash-0731": {
      "displayName": "DeepSeek V4 Flash 0731",
      "description": "Official DeepSeek V4 Flash release with enhanced agentic capabilities and integrated DSpark speculative decoding",
      "contextWindow": 1310720,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-07-31",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.04,
        "outputPerMillionTokens": 0.08,
        "cacheReadPerMillionTokens": 0.008
      }
    },
    "deepseek/deepseek-v4-flash-vision-exp": {
      "displayName": "DeepSeek V4 Flash Vision Exp",
      "description": "Fast DeepSeek model for efficient chat, coding help, and agent loops",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-21",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.22,
        "outputPerMillionTokens": 0.66,
        "cacheReadPerMillionTokens": 0.007
      }
    },
    "deepseek/deepseek-v4-pro": {
      "displayName": "DeepSeek V4 Pro",
      "description": "Open MoE flagship with million-token context for coding and long agent runs",
      "contextWindow": 1048576,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-04-24",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.799182,
        "outputPerMillionTokens": 1.598364,
        "cacheReadPerMillionTokens": 0.066599
      }
    },
    "deepseek/deepseek-v4-pro-0813": {
      "displayName": "DeepSeek V4 Pro 0813",
      "description": "DeepSeek V4 Pro snapshot with million-token context and support for thinking and non-thinking modes",
      "contextWindow": 1048576,
      "maxOutputTokens": 393216,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.57816,
        "outputPerMillionTokens": 1.73448,
        "cacheReadPerMillionTokens": 0.018396
      }
    },
    "deepseek/deepseek-v4.1-flash": {
      "displayName": "DeepSeek V4.1 Flash",
      "description": "Fast DeepSeek model for efficient chat, coding help, and agent loops",
      "contextWindow": 1048576,
      "maxOutputTokens": 384000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "knowledgeCutoff": "2025-05",
      "structuredOutput": true,
      "lastUpdated": "2026-09-10",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.003
      }
    },
    "dots-studio/dots-3-note-preview:free": {
      "displayName": "Dots3-Note Preview (free)",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 512000,
      "maxOutputTokens": 460800,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "google/gemini-2.5-flash": {
      "displayName": "Gemini 2.5 Flash",
      "description": "Fast Gemini workhorse for multimodal apps where latency and price matter",
      "contextWindow": 1048576,
      "maxOutputTokens": 65535,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.03,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-2.5-flash-image": {
      "displayName": "Nano Banana",
      "description": "Nano Banana image model for fast generation, edits, and character-consistent assets",
      "contextWindow": 32768,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06",
      "structuredOutput": true,
      "lastUpdated": "2025-08-26",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.03,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-2.5-flash-lite": {
      "displayName": "Gemini 2.5 Flash-Lite",
      "description": "Lean Gemini 2.5 lane for cheap multimodal traffic and quick agents",
      "contextWindow": 1048576,
      "maxOutputTokens": 65535,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.01,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-2.5-pro": {
      "displayName": "Gemini 2.5 Pro",
      "description": "Google's proven reasoning model for coding, math, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-2.5-pro-preview": {
      "displayName": "Gemini 2.5 Pro Preview 06-05",
      "description": "Advanced Gemini model for complex reasoning, coding, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01-31",
      "structuredOutput": true,
      "lastUpdated": "2025-06-05",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-2.5-pro-preview-05-06": {
      "displayName": "Gemini 2.5 Pro Preview 05-06",
      "description": "Advanced Gemini model for complex reasoning, coding, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65535,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01-31",
      "structuredOutput": true,
      "lastUpdated": "2025-05-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-3-flash-preview": {
      "displayName": "Gemini 3 Flash Preview",
      "description": "New Gemini flash lane bringing frontier-style multimodal reasoning to cheaper runs",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-12-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3,
        "cacheReadPerMillionTokens": 0.05,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-3-pro-image": {
      "displayName": "Nano Banana Pro",
      "description": "Nano Banana Pro for higher-fidelity image generation and design-heavy edits",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-3-pro-image-preview": {
      "displayName": "Nano Banana Pro Preview",
      "description": "Nano Banana Pro for higher-fidelity image generation and design-heavy edits",
      "contextWindow": 65536,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2025-11-20",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-3.1-flash-image": {
      "displayName": "Nano Banana 2",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-28",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3
      }
    },
    "google/gemini-3.1-flash-image-preview": {
      "displayName": "Nano Banana 2 Preview",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 65536,
      "maxOutputTokens": 58982,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-02-26",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 3
      }
    },
    "google/gemini-3.1-flash-lite": {
      "displayName": "Gemini 3.1 Flash Lite",
      "description": "Low-latency Gemini model for high-volume multimodal and agent workloads",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1.5,
        "cacheReadPerMillionTokens": 0.025,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-3.1-flash-lite-image": {
      "displayName": "Nano Banana 2 Lite",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 65536,
      "maxOutputTokens": 58982,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": false,
      "lastUpdated": "2026-06-30",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1.5
      }
    },
    "google/gemini-3.1-flash-lite-preview": {
      "displayName": "Gemini 3.1 Flash Lite Preview",
      "description": "Low-latency Gemini model for high-volume multimodal and agent workloads",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-03-03",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 1.5,
        "cacheReadPerMillionTokens": 0.025,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-3.1-pro-preview": {
      "displayName": "Gemini 3.1 Pro Preview",
      "description": "Reasoning-first Gemini preview for agentic coding and complex problem solving",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-02-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-3.1-pro-preview-customtools": {
      "displayName": "Gemini 3.1 Pro Preview Custom Tools",
      "description": "Advanced Gemini model for complex reasoning, coding, and multimodal analysis",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-02-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "google/gemini-3.5-flash": {
      "displayName": "Gemini 3.5 Flash",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.5,
        "outputPerMillionTokens": 9,
        "cacheReadPerMillionTokens": 0.15,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-3.5-flash-lite": {
      "displayName": "Gemini 3.5 Flash Lite",
      "description": "Low-latency Gemini model for high-volume multimodal and agent workloads",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.03,
        "cacheWritePerMillionTokens": 0.083333
      }
    },
    "google/gemini-3.6-flash": {
      "displayName": "Gemini 3.6 Flash",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075,
        "cacheWritePerMillionTokens": 0.041667
      }
    },
    "google/gemini-3.7-flash": {
      "displayName": "Gemini 3.7 Flash",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03",
      "structuredOutput": true,
      "lastUpdated": "2026-08-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075,
        "cacheWritePerMillionTokens": 0.041667
      }
    },
    "google/gemini-3.8-flash": {
      "displayName": "Gemini 3.8 Flash",
      "description": "Fast Gemini model balancing multimodal reasoning, tool use, and cost",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 3.75,
        "cacheReadPerMillionTokens": 0.075,
        "cacheWritePerMillionTokens": 0.041667
      }
    },
    "google/gemma-2-27b-it": {
      "displayName": "Gemma 2 27B",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 8192,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2024-07-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.65,
        "outputPerMillionTokens": 0.65
      }
    },
    "google/gemma-3-12b-it": {
      "displayName": "Gemma 3 12B IT",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08",
      "structuredOutput": true,
      "lastUpdated": "2025-03-12",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.15
      }
    },
    "google/gemma-3-27b-it": {
      "displayName": "Gemma 3 27B IT",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08",
      "structuredOutput": true,
      "lastUpdated": "2025-03-12",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.08,
        "outputPerMillionTokens": 0.45,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "google/gemma-3-4b-it": {
      "displayName": "Gemma 3 4B IT",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08",
      "structuredOutput": true,
      "lastUpdated": "2025-03-12",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.1
      }
    },
    "google/gemma-4-26b-a4b-it": {
      "displayName": "Gemma 4 26B A4B IT",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.042,
        "outputPerMillionTokens": 0.22
      }
    },
    "google/gemma-4-26b-a4b-it:free": {
      "displayName": "Gemma 4 26B A4B  (free)",
      "description": "Open Gemma instruction model for efficient chat and self-hosted deployments",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "google/gemma-4-31b-it": {
      "displayName": "Gemma 4 31B IT",
      "description": "Largest Gemma 4 instruction model for open, self-hosted chat and reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.09,
        "outputPerMillionTokens": 0.34,
        "cacheReadPerMillionTokens": 0.05
      }
    },
    "google/gemma-4-31b-it:free": {
      "displayName": "Gemma 4 31B (free)",
      "description": "Largest Gemma 4 instruction model for open, self-hosted chat and reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "google/lyria-3-clip-preview": {
      "displayName": "Lyria 3 Clip Preview",
      "description": "Speech generation model for controllable voice, narration, and audio delivery",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-03-25",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "google/lyria-3-pro-preview": {
      "displayName": "Lyria 3 Pro Preview",
      "description": "Speech generation model for controllable voice, narration, and audio delivery",
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-03-25",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "gryphe/mythomax-l2-13b": {
      "displayName": "MythoMax 13B",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 8192,
      "maxOutputTokens": 3686,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-06-30",
      "structuredOutput": true,
      "lastUpdated": "2023-07-02",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06,
        "outputPerMillionTokens": 0.06
      }
    },
    "ibm-granite/granite-4.0-h-micro": {
      "displayName": "Granite 4.0 Micro",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 131000,
      "maxOutputTokens": 117900,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-10-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.017,
        "outputPerMillionTokens": 0.112
      }
    },
    "ibm-granite/granite-4.2-8b": {
      "displayName": "Granite 4.2 8B",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-31",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06,
        "outputPerMillionTokens": 0.25,
        "cacheReadPerMillionTokens": 0.015
      }
    },
    "inception/mercury-2": {
      "displayName": "Mercury 2",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 128000,
      "maxOutputTokens": 50000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-03-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 0.75,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "inception/mercury-2.5": {
      "displayName": "Mercury 2.5",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 260000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-08",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.04,
        "outputPerMillionTokens": 0.15,
        "cacheReadPerMillionTokens": 0.004
      }
    },
    "inclusionai/ling-3.0-flash": {
      "displayName": "Ling 3.0 Flash",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.021,
        "outputPerMillionTokens": 0.063,
        "cacheReadPerMillionTokens": 0.0042
      }
    },
    "inclusionai/ling-3.0-flash-fin": {
      "displayName": "Ling 3.0 Flash Fin",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06,
        "outputPerMillionTokens": 0.18,
        "cacheReadPerMillionTokens": 0.012
      }
    },
    "inclusionai/ling-3.0-flash-fin:free": {
      "displayName": "Ling 3.0 Flash Fin (free)",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-08-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "inclusionai/ling-3.0-flash-sante:free": {
      "displayName": "Ling 3.0 Flash Sante (free)",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-09-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "inclusionai/ling-3.0-flash-vl": {
      "displayName": "Ling 3.0 Flash VL",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-09-10",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06,
        "outputPerMillionTokens": 0.18,
        "cacheReadPerMillionTokens": 0.012
      }
    },
    "inclusionai/ling-3.0-flash-vl:free": {
      "displayName": "Ling 3.0 Flash VL (free)",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-09-10",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "inference-net/schematron-v2-small": {
      "displayName": "Schematron V2 Small",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-09-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.23
      }
    },
    "inference-net/schematron-v2-turbo": {
      "displayName": "Schematron V2 Turbo",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 128000,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-09-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.03,
        "outputPerMillionTokens": 0.15
      }
    },
    "kwaipilot/kat-coder-pro-v2": {
      "displayName": "KAT-Coder-Pro V2",
      "description": "Coding model for repository understanding, refactors, and agentic engineering tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 144000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.06
      }
    },
    "kwaipilot/kat-coder-pro-v2.5": {
      "displayName": "KAT-Coder-Pro V2.5",
      "description": "Coding model for repository understanding, refactors, and agentic engineering tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-07-10",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.74,
        "outputPerMillionTokens": 2.96,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "liquid/lfm-2.5-2.6b:free": {
      "displayName": "LFM2.5-2.6B (free)",
      "description": "Free provider route for experiments, demos, and cost-sensitive chat workloads",
      "contextWindow": 65536,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "mancer/weaver": {
      "displayName": "Weaver (alpha)",
      "description": "General-purpose chat model for instruction following, writing, and analysis",
      "contextWindow": 8000,
      "maxOutputTokens": 6000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-06-30",
      "structuredOutput": false,
      "lastUpdated": "2023-08-02",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 0.75
      }
    },
    "meituan/longcat-2.0": {
      "displayName": "LongCat 2.0",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 1048756,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.006
      }
    },
    "meta-llama/llama-3.1-70b-instruct": {
      "displayName": "Llama-3.1-70B-Instruct",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12",
      "structuredOutput": true,
      "lastUpdated": "2024-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.72,
        "outputPerMillionTokens": 0.72
      }
    },
    "meta-llama/llama-3.1-8b-instruct": {
      "displayName": "Llama-3.1-8B-Instruct",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12",
      "structuredOutput": true,
      "lastUpdated": "2024-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.08,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "meta-llama/llama-3.2-1b-instruct": {
      "displayName": "Llama 3.2 1B Instruct",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 60000,
      "maxOutputTokens": 54000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": false,
      "lastUpdated": "2024-09-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.027,
        "outputPerMillionTokens": 0.201
      }
    },
    "meta-llama/llama-3.2-3b-instruct": {
      "displayName": "Llama 3.2 3B Instruct",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-09-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.33
      }
    },
    "meta-llama/llama-3.3-70b-instruct": {
      "displayName": "Llama-3.3-70B-Instruct",
      "description": "Popular open Llama workhorse for multilingual chat, coding, and self-hosting",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12",
      "structuredOutput": true,
      "lastUpdated": "2024-12-06",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.32
      }
    },
    "meta-llama/llama-4-maverick": {
      "displayName": "Llama 4 Maverick",
      "description": "Open multimodal Llama model for strong reasoning and fast responses",
      "contextWindow": 1048576,
      "maxOutputTokens": 115200,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-04-05",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.696
      }
    },
    "meta-llama/llama-4-scout": {
      "displayName": "Llama 4 Scout",
      "description": "Open multimodal Llama model for long-context analysis and efficient agents",
      "contextWindow": 1310720,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-04-05",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.3
      }
    },
    "meta-llama/llama-guard-4-12b": {
      "displayName": "Llama Guard 4 12B",
      "description": "Safety model for policy screening, moderation, and risk-aware routing workflows",
      "contextWindow": 163840,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08-31",
      "structuredOutput": false,
      "lastUpdated": "2025-04-30",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.18,
        "outputPerMillionTokens": 0.18
      }
    },
    "meta/muse-glimmer-30b": {
      "displayName": "Muse Glimmer 30B",
      "description": "Muse Glimmer is a 30-billion-parameter open-weight multimodal model from Meta Superintelligence Labs, distilled from Muse Spark for always-on local agents, tool use, coding, and image understanding.",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2026-01-04",
      "structuredOutput": true,
      "lastUpdated": "2026-08-10",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.1,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "meta/muse-spark-1.1": {
      "displayName": "Muse Spark 1.1",
      "description": "Open Llama multimodal model for image understanding and text reasoning",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 4.25,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "meta/muse-spark-1.2": {
      "displayName": "Muse Spark 1.2",
      "description": "Muse Spark 1.2 is a coding-focused update to Muse Spark 1.1 with improvements in code generation, complex debugging, codebase understanding, and end-to-end developer workflows.",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 4.25,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "meta/muse-spark-1.2-contributor": {
      "displayName": "Muse Spark 1.2 Contributor",
      "description": "Open Llama multimodal model for image understanding and text reasoning",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-21",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.2,
        "cacheReadPerMillionTokens": 0.002
      }
    },
    "meta/muse-spark-1.3": {
      "displayName": "Muse Spark 1.3",
      "description": "Open Llama multimodal model for image understanding and text reasoning",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 4.25,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "meta/muse-spark-1.3-contributor": {
      "displayName": "Muse Spark 1.3 Contributor",
      "description": "Open Llama multimodal model for image understanding and text reasoning",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.2,
        "cacheReadPerMillionTokens": 0.002
      }
    },
    "microsoft/phi-4": {
      "displayName": "Phi 4",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 16384,
      "maxOutputTokens": 14745,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-01-10",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.07,
        "outputPerMillionTokens": 0.14
      }
    },
    "microsoft/wizardlm-2-8x22b": {
      "displayName": "WizardLM-2 8x22B",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 65535,
      "maxOutputTokens": 8000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04-30",
      "structuredOutput": false,
      "lastUpdated": "2024-04-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.62,
        "outputPerMillionTokens": 0.62
      }
    },
    "minimax/minimax-01": {
      "displayName": "MiniMax-01",
      "description": "MiniMax multimodal coding model for long-context reasoning and agent tasks",
      "contextWindow": 1000192,
      "maxOutputTokens": 900172,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-03-31",
      "structuredOutput": false,
      "lastUpdated": "2025-01-15",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.1
      }
    },
    "minimax/minimax-m1": {
      "displayName": "MiniMax M1",
      "description": "MiniMax model for chat, coding, office work, and agentic tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 40000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": false,
      "lastUpdated": "2025-06-17",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.55,
        "outputPerMillionTokens": 2.2
      }
    },
    "minimax/minimax-m2": {
      "displayName": "MiniMax-M2",
      "description": "Efficient open MiniMax model built for coding agents and tool-heavy workflows",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-10-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.255,
        "outputPerMillionTokens": 1.02
      }
    },
    "minimax/minimax-m2-her": {
      "displayName": "MiniMax-M2 Her",
      "description": "MiniMax model for chat, coding, office work, and agentic tasks",
      "contextWindow": 65536,
      "maxOutputTokens": 2048,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-01-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "minimax/minimax-m2.1": {
      "displayName": "MiniMax-M2.1",
      "description": "Earlier MiniMax agent model for practical coding and productivity tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-12-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "minimax/minimax-m2.5": {
      "displayName": "MiniMax-M2.5",
      "description": "Prior MiniMax coding model for agent workflows, office edits, and automation",
      "contextWindow": 204800,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.27,
        "outputPerMillionTokens": 1.08,
        "cacheReadPerMillionTokens": 0.027
      }
    },
    "minimax/minimax-m2.7": {
      "displayName": "MiniMax-M2.7",
      "description": "Open MiniMax flagship for coding agents, office automation, and complex environments",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-18",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.06
      }
    },
    "minimax/minimax-m3": {
      "displayName": "MiniMax-M3",
      "description": "MiniMax multimodal model for long-context coding, perception, and agent planning",
      "contextWindow": 1048576,
      "maxOutputTokens": 512000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-06-01",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.06
      }
    },
    "mistralai/codestral-2508": {
      "displayName": "Codestral 2508",
      "description": "Mistral coding model for code completion, generation, and developer workflows",
      "contextWindow": 256000,
      "maxOutputTokens": 204800,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-08-01",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 0.9,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "mistralai/devstral-2512": {
      "displayName": "Devstral 2",
      "description": "Mistral coding agent model for repository tasks and software engineering workflows",
      "contextWindow": 262144,
      "maxOutputTokens": 209715,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-12",
      "structuredOutput": true,
      "lastUpdated": "2025-12-09",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "mistralai/ministral-14b-2512": {
      "displayName": "Ministral 3 14B 2512",
      "description": "Compact Mistral model for edge, latency-sensitive, and cost-efficient workloads",
      "contextWindow": 262144,
      "maxOutputTokens": 209715,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-02",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.2,
        "cacheReadPerMillionTokens": 0.02
      }
    },
    "mistralai/ministral-3b-2512": {
      "displayName": "Ministral 3 3B 2512",
      "description": "Compact Mistral model for edge, latency-sensitive, and cost-efficient workloads",
      "contextWindow": 131072,
      "maxOutputTokens": 104857,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-02",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.1,
        "cacheReadPerMillionTokens": 0.01
      }
    },
    "mistralai/ministral-8b-2512": {
      "displayName": "Ministral 3 8B 2512",
      "description": "Compact Mistral model for edge, latency-sensitive, and cost-efficient workloads",
      "contextWindow": 262144,
      "maxOutputTokens": 209715,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-02",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.15,
        "cacheReadPerMillionTokens": 0.015
      }
    },
    "mistralai/mistral-large": {
      "displayName": "Mistral Large",
      "description": "Flagship Mistral model for advanced reasoning, coding, and multilingual work",
      "contextWindow": 128000,
      "maxOutputTokens": 102400,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-11-30",
      "structuredOutput": true,
      "lastUpdated": "2024-02-26",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "mistralai/mistral-large-2407": {
      "displayName": "Mistral Large 2407",
      "description": "Flagship Mistral model for advanced reasoning, coding, and multilingual work",
      "contextWindow": 131072,
      "maxOutputTokens": 104857,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-03-31",
      "structuredOutput": true,
      "lastUpdated": "2024-11-19",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "mistralai/mistral-large-2512": {
      "displayName": "Mistral Large 3",
      "description": "Mistral's largest general model for enterprise agents, coding, and multilingual reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 209715,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-11",
      "structuredOutput": true,
      "lastUpdated": "2025-12-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 1.5,
        "cacheReadPerMillionTokens": 0.05
      }
    },
    "mistralai/mistral-medium-3": {
      "displayName": "Mistral Medium 3",
      "description": "Mistral model for multilingual chat, reasoning, and tool-assisted workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 104857,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-05-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "mistralai/mistral-medium-3-5": {
      "displayName": "Mistral Medium 3.5",
      "description": "Mistral model for multilingual chat, reasoning, and tool-assisted workflows",
      "contextWindow": 262144,
      "maxOutputTokens": 209715,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-04-30",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.5,
        "outputPerMillionTokens": 7.5
      }
    },
    "mistralai/mistral-medium-3.1": {
      "displayName": "Mistral Medium 3.1",
      "description": "Mistral model for multilingual chat, reasoning, and tool-assisted workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 104857,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "mistralai/mistral-nemo": {
      "displayName": "Mistral Nemo",
      "description": "Efficient Mistral-NVIDIA open model for multilingual chat and local deployment",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-07",
      "structuredOutput": true,
      "lastUpdated": "2024-07-01",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.019,
        "outputPerMillionTokens": 0.03
      }
    },
    "mistralai/mistral-saba": {
      "displayName": "Saba",
      "description": "Mistral model for multilingual chat, reasoning, and tool-assisted workflows",
      "contextWindow": 32768,
      "maxOutputTokens": 26214,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-02-17",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.02
      }
    },
    "mistralai/mistral-small-24b-instruct-2501": {
      "displayName": "Mistral Small 3",
      "description": "Efficient Mistral model for fast chat, extraction, and production assistants",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-10-31",
      "structuredOutput": true,
      "lastUpdated": "2025-01-30",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.08
      }
    },
    "mistralai/mistral-small-2603": {
      "displayName": "Mistral Small 4",
      "description": "Fast Mistral production model for chat, extraction, and cost-sensitive agents",
      "contextWindow": 262144,
      "maxOutputTokens": 209715,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "high": "high"
      },
      "knowledgeCutoff": "2025-06",
      "structuredOutput": true,
      "lastUpdated": "2026-03-16",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.015
      }
    },
    "mistralai/mistral-small-3.1-24b-instruct": {
      "displayName": "Mistral Small 3.1 24B",
      "description": "Efficient Mistral model for fast chat, extraction, and production assistants",
      "contextWindow": 128000,
      "maxOutputTokens": 102400,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-10-31",
      "structuredOutput": false,
      "lastUpdated": "2025-03-17",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.351,
        "outputPerMillionTokens": 0.555
      }
    },
    "mistralai/mistral-small-3.2-24b-instruct": {
      "displayName": "Mistral Small 3.2 24B",
      "description": "Efficient Mistral model for fast chat, extraction, and production assistants",
      "contextWindow": 256000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-10-31",
      "structuredOutput": true,
      "lastUpdated": "2025-06-20",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.2
      }
    },
    "mistralai/mixtral-8x22b-instruct": {
      "displayName": "Mixtral 8x22B Instruct",
      "description": "Mistral model for multilingual chat, reasoning, and tool-assisted workflows",
      "contextWindow": 65536,
      "maxOutputTokens": 52428,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-01-31",
      "structuredOutput": true,
      "lastUpdated": "2024-04-17",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "mistralai/voxtral-small-24b-2507": {
      "displayName": "Voxtral Small 24B 2507",
      "description": "Efficient Mistral model for fast chat, extraction, and production assistants",
      "contextWindow": 32768,
      "maxOutputTokens": 26214,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-07-15",
      "modalities": {
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.3,
        "cacheReadPerMillionTokens": 0.01
      }
    },
    "moonshotai/kimi-k2": {
      "displayName": "Kimi K2 0711",
      "description": "Kimi model for long-context chat, coding, and agentic reasoning",
      "contextWindow": 131072,
      "maxOutputTokens": 100352,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-12-31",
      "structuredOutput": false,
      "lastUpdated": "2025-07-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.57,
        "outputPerMillionTokens": 2.3
      }
    },
    "moonshotai/kimi-k2-0905": {
      "displayName": "Kimi K2 0905",
      "description": "Kimi model for long-context chat, coding, and agentic reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 100352,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-12-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.5
      }
    },
    "moonshotai/kimi-k2-thinking": {
      "displayName": "Kimi K2 Thinking",
      "description": "Thinking Kimi model for slower research passes, planning, and hard technical questions",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08",
      "structuredOutput": true,
      "lastUpdated": "2025-11-06",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.5
      }
    },
    "moonshotai/kimi-k2.5": {
      "displayName": "Kimi K2.5",
      "description": "Earlier Kimi frontier model for long-context agents, coding, and multimodal work",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-01",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.45,
        "outputPerMillionTokens": 2.25,
        "cacheReadPerMillionTokens": 0.07
      }
    },
    "moonshotai/kimi-k2.6": {
      "displayName": "Kimi K2.6",
      "description": "Multimodal Kimi workhorse for agent loops, coding tasks, and visual context",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.95,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.16
      }
    },
    "moonshotai/kimi-k2.7-code": {
      "displayName": "Kimi K2.7 Code",
      "description": "Coding-focused Kimi model, stronger on long-horizon repo work with less overthinking",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": true,
      "lastUpdated": "2026-06-12",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.71,
        "outputPerMillionTokens": 3.5,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "moonshotai/kimi-k3": {
      "displayName": "Kimi K3",
      "description": "Kimi multimodal agent model for visual understanding, coding, and planning",
      "contextWindow": 1048576,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.302729,
        "outputPerMillionTokens": 11.550195,
        "cacheReadPerMillionTokens": 0.263169
      }
    },
    "morph/morph-v3-fast": {
      "displayName": "Morph V3 Fast",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 81920,
      "maxOutputTokens": 38000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-07-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 1.2
      }
    },
    "morph/morph-v3-large": {
      "displayName": "Morph V3 Large",
      "description": "Flagship model for demanding analysis, coding, and production agent workflows",
      "contextWindow": 262144,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-07-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.9,
        "outputPerMillionTokens": 1.9
      }
    },
    "nex-agi/nex-n2.5-mini:free": {
      "displayName": "Nex-N2.5-Mini (free)",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-08",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "nex-agi/nex-n2.5-pro:free": {
      "displayName": "Nex-N2.5-Pro (free)",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-08",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "nousresearch/hermes-3-llama-3.1-405b": {
      "displayName": "Hermes 3 405B Instruct",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-08-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 1
      }
    },
    "nousresearch/hermes-3-llama-3.1-70b": {
      "displayName": "Hermes 3 70B Instruct",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-08-18",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.7,
        "outputPerMillionTokens": 0.7
      }
    },
    "nousresearch/hermes-4-405b": {
      "displayName": "Hermes 4 405B",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-08-31",
      "structuredOutput": false,
      "lastUpdated": "2025-08-26",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 3
      }
    },
    "nvidia/nemotron-3-nano-30b-a3b": {
      "displayName": "Nemotron 3 Nano 30B A3B",
      "description": "Small Nemotron 3 MoE for efficient coding, math, and long-context agents",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-12-15",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.2,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": {
      "displayName": "Nemotron 3 Nano Omni (free)",
      "description": "Open Nemotron omni model combining reasoning with text, vision, and audio",
      "contextWindow": 256000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-04-28",
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "nvidia/nemotron-3-super-120b-a12b": {
      "displayName": "Nemotron 3 Super 120B A12B",
      "description": "Nemotron middle tier for collaborative agents and high-volume reasoning workloads",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-03-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.085,
        "outputPerMillionTokens": 0.4
      }
    },
    "nvidia/nemotron-3-super-120b-a12b:free": {
      "displayName": "Nemotron 3 Super (free)",
      "description": "Nemotron middle tier for collaborative agents and high-volume reasoning workloads",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-03-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "nvidia/nemotron-3-ultra-550b-a55b": {
      "displayName": "Nemotron 3 Ultra 550B A55B",
      "description": "Largest Nemotron 3 model for maximum open-weight reasoning and agent accuracy",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.625,
        "outputPerMillionTokens": 3.125,
        "cacheReadPerMillionTokens": 0.1875
      }
    },
    "nvidia/nemotron-3-ultra-550b-a55b:free": {
      "displayName": "Nemotron 3 Ultra (free)",
      "description": "Largest Nemotron 3 model for maximum open-weight reasoning and agent accuracy",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": false,
      "lastUpdated": "2026-06-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "nvidia/nemotron-3.5-content-safety": {
      "displayName": "Nemotron 3.5 Content Safety",
      "description": "Safety model for policy screening, moderation, and risk-aware routing workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-06-04",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 0.2
      }
    },
    "nvidia/nemotron-3.5-content-safety:free": {
      "displayName": "Nemotron 3.5 Content Safety (free)",
      "description": "Safety model for policy screening, moderation, and risk-aware routing workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-06-04",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "nvidia/nemotron-3.5-lightning": {
      "displayName": "Nemotron 3.5 Lightning 30B A3B",
      "description": "Nemotron model for efficient reasoning, coding, and specialized AI agents",
      "contextWindow": 262144,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.08,
        "outputPerMillionTokens": 0.2,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "nvidia/nemotron-3.5-lightning:free": {
      "displayName": "Nemotron 3.5 Lightning (free)",
      "description": "Nemotron model for efficient reasoning, coding, and specialized AI agents",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-08-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "openai/gpt-3.5-turbo": {
      "displayName": "GPT-3.5-turbo",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2021-09-01",
      "structuredOutput": true,
      "lastUpdated": "2023-11-06",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.5,
        "outputPerMillionTokens": 1.5
      }
    },
    "openai/gpt-3.5-turbo-0613": {
      "displayName": "GPT-3.5 Turbo (older v0613)",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 4095,
      "maxOutputTokens": 3685,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2021-09-30",
      "structuredOutput": true,
      "lastUpdated": "2024-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 2
      }
    },
    "openai/gpt-3.5-turbo-16k": {
      "displayName": "GPT-3.5 Turbo 16k",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2021-09-30",
      "structuredOutput": true,
      "lastUpdated": "2023-08-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 4
      }
    },
    "openai/gpt-3.5-turbo-instruct": {
      "displayName": "GPT-3.5 Turbo Instruct",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 4095,
      "maxOutputTokens": 3685,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2021-09-30",
      "structuredOutput": true,
      "lastUpdated": "2023-09-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.5,
        "outputPerMillionTokens": 2
      }
    },
    "openai/gpt-4": {
      "displayName": "GPT-4",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 8191,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-11",
      "structuredOutput": true,
      "lastUpdated": "2024-04-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 30,
        "outputPerMillionTokens": 60
      }
    },
    "openai/gpt-4-turbo": {
      "displayName": "GPT-4 Turbo",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12",
      "structuredOutput": true,
      "lastUpdated": "2024-04-09",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 30
      }
    },
    "openai/gpt-4-turbo-preview": {
      "displayName": "GPT-4 Turbo Preview",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-01-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 30
      }
    },
    "openai/gpt-4.1": {
      "displayName": "GPT-4.1",
      "description": "Long-lived GPT workhorse for coding, instruction following, and production apps",
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 8,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "openai/gpt-4.1-mini": {
      "displayName": "GPT-4.1 mini",
      "description": "Affordable GPT-4.1 lane for fast coding help and structured extraction",
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 1.6,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "openai/gpt-4.1-nano": {
      "displayName": "GPT-4.1 nano",
      "description": "Tiny GPT-4.1 option for classification, routing, and very high-volume tasks",
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04-14",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "openai/gpt-4o": {
      "displayName": "GPT-4o",
      "description": "Omni-era GPT for multimodal chat, practical coding, and general assistants",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-08-06",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "openai/gpt-4o-2024-05-13": {
      "displayName": "GPT-4o (2024-05-13)",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-05-13",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 15
      }
    },
    "openai/gpt-4o-2024-08-06": {
      "displayName": "GPT-4o (2024-08-06)",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-08-06",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "openai/gpt-4o-2024-11-20": {
      "displayName": "GPT-4o (2024-11-20)",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-11-20",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "openai/gpt-4o-mini": {
      "displayName": "GPT-4o mini",
      "description": "Small omni GPT for cheap multimodal assistance and production-scale traffic",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-07-18",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "openai/gpt-4o-mini-2024-07-18": {
      "displayName": "GPT-4o-mini (2024-07-18)",
      "description": "Compact GPT model for low-latency assistance and high-volume workloads",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-10-31",
      "structuredOutput": true,
      "lastUpdated": "2024-07-18",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "openai/gpt-5": {
      "displayName": "GPT-5",
      "description": "Original GPT-5 workhorse for reasoning, coding, writing, and tool workflows",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125
      }
    },
    "openai/gpt-5-image": {
      "displayName": "GPT-5 Image",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 400000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-10-01",
      "structuredOutput": true,
      "lastUpdated": "2025-10-14",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "image",
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 1.25
      }
    },
    "openai/gpt-5-image-mini": {
      "displayName": "GPT-5 Image Mini",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 400000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-10-16",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "image",
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.25
      }
    },
    "openai/gpt-5-mini": {
      "displayName": "GPT-5 Mini",
      "description": "Small GPT-5 for responsive agents, coding help, and everyday automation",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "openai/gpt-5-nano": {
      "displayName": "GPT-5 Nano",
      "description": "Tiny GPT-5 lane for routing, extraction, classification, and bulk jobs",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-05-30",
      "structuredOutput": true,
      "lastUpdated": "2025-08-07",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.05,
        "outputPerMillionTokens": 0.4,
        "cacheReadPerMillionTokens": 0.005
      }
    },
    "openai/gpt-5-pro": {
      "displayName": "GPT-5 Pro",
      "description": "Higher-accuracy GPT-5 tier for tough analysis, coding reviews, and planning",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-10-06",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 15,
        "outputPerMillionTokens": 120
      }
    },
    "openai/gpt-5.1": {
      "displayName": "GPT-5.1",
      "description": "Sharper GPT-5 generation for coding, product work, and tool-assisted tasks",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-11-13",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125
      }
    },
    "openai/gpt-5.1-codex": {
      "displayName": "GPT-5.1 Codex",
      "description": "Codex GPT for repository edits, code review, and practical software agents",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-11-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.13
      }
    },
    "openai/gpt-5.1-codex-max": {
      "displayName": "GPT-5.1 Codex Max",
      "description": "Coding-optimized GPT model for repository edits, reviews, and agentic software work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-11-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.125
      }
    },
    "openai/gpt-5.1-codex-mini": {
      "displayName": "GPT-5.1 Codex mini",
      "description": "Coding-optimized GPT model for repository edits, reviews, and agentic software work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2024-09-30",
      "structuredOutput": true,
      "lastUpdated": "2025-11-13",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.25,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "openai/gpt-5.2": {
      "displayName": "GPT-5.2",
      "description": "Reliable GPT generation for broad coding, writing, and tool-assisted product work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-12-11",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "openai/gpt-5.2-chat": {
      "displayName": "GPT-5.2 Chat",
      "description": "Chat-tuned GPT model for conversational assistance, writing, and tool workflows",
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-12-10",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "openai/gpt-5.2-codex": {
      "displayName": "GPT-5.2 Codex",
      "description": "Code-specialist GPT for repository edits, reviews, and long-running software agents",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-12-11",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "openai/gpt-5.2-pro": {
      "displayName": "GPT-5.2 Pro",
      "description": "Higher-accuracy GPT-5.2 variant for tougher reasoning and review workflows",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2025-12-11",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 21,
        "outputPerMillionTokens": 168
      }
    },
    "openai/gpt-5.3-codex": {
      "displayName": "GPT-5.3 Codex",
      "description": "Coding-optimized GPT model for repository edits, reviews, and agentic software work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-02-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.75,
        "outputPerMillionTokens": 14,
        "cacheReadPerMillionTokens": 0.175
      }
    },
    "openai/gpt-5.4": {
      "displayName": "GPT-5.4",
      "description": "Agent-ready GPT for coding and computer-use workflows at a lower cost",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 0.25
      }
    },
    "openai/gpt-5.4-image-2": {
      "displayName": "GPT-5.4 Image 2",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "image",
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 8,
        "outputPerMillionTokens": 15,
        "cacheReadPerMillionTokens": 2
      }
    },
    "openai/gpt-5.4-mini": {
      "displayName": "GPT-5.4 mini",
      "description": "Strong small GPT for coding subagents, quick tool use, and high-volume work",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-17",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.75,
        "outputPerMillionTokens": 4.5,
        "cacheReadPerMillionTokens": 0.075
      }
    },
    "openai/gpt-5.4-nano": {
      "displayName": "GPT-5.4 nano",
      "description": "Cheapest GPT-5.4 lane for simple routing, extraction, and bulk automation",
      "contextWindow": 400000,
      "maxInputTokens": 272000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-17",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.25,
        "cacheReadPerMillionTokens": 0.02
      }
    },
    "openai/gpt-5.4-pro": {
      "displayName": "GPT-5.4 Pro",
      "description": "More exact GPT-5.4 tier for demanding professional reasoning and agent tasks",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-08-31",
      "structuredOutput": true,
      "lastUpdated": "2026-03-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 30,
        "outputPerMillionTokens": 180
      }
    },
    "openai/gpt-5.5": {
      "displayName": "GPT-5.5",
      "description": "Default frontier GPT for coding, computer use, research, and knowledge work",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-12-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 30,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "openai/gpt-5.5-pro": {
      "displayName": "GPT-5.5 Pro",
      "description": "Highest-accuracy GPT-5.5 tier for slower, precision-heavy reasoning and coding",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-12-01",
      "structuredOutput": true,
      "lastUpdated": "2026-04-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 30,
        "outputPerMillionTokens": 180
      }
    },
    "openai/gpt-5.6-luna": {
      "displayName": "GPT-5.6 Luna",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.02,
        "cacheWritePerMillionTokens": 0.25
      }
    },
    "openai/gpt-5.6-luna-pro": {
      "displayName": "GPT-5.6 Luna Pro",
      "description": "Frontier GPT model for professional reasoning, coding, and multimodal work",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.02,
        "cacheWritePerMillionTokens": 0.25
      }
    },
    "openai/gpt-5.6-sol": {
      "displayName": "GPT-5.6 Sol",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "openai/gpt-5.6-sol-pro": {
      "displayName": "GPT-5.6 Sol Pro",
      "description": "Frontier GPT model for professional reasoning, coding, and multimodal work",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 10,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "openai/gpt-5.6-terra": {
      "displayName": "GPT-5.6 Terra",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "openai/gpt-5.6-terra-pro": {
      "displayName": "GPT-5.6 Terra Pro",
      "description": "Frontier GPT model for professional reasoning, coding, and multimodal work",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-02-16",
      "structuredOutput": true,
      "lastUpdated": "2026-07-09",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 12,
        "cacheReadPerMillionTokens": 0.2,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "openai/gpt-6-astra": {
      "displayName": "GPT-6 Astra",
      "description": "GPT model for general reasoning, writing, coding, and tool-assisted tasks",
      "contextWindow": 1050000,
      "maxInputTokens": 922000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-04-30",
      "structuredOutput": true,
      "lastUpdated": "2026-09-04",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 1,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "openai/gpt-6-astra-pro": {
      "displayName": "GPT-6 Astra Pro",
      "description": "Frontier GPT model for professional reasoning, coding, and multimodal work",
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-04",
      "modalities": {
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 10,
        "outputPerMillionTokens": 50,
        "cacheReadPerMillionTokens": 1,
        "cacheWritePerMillionTokens": 12.5
      }
    },
    "openai/gpt-audio": {
      "displayName": "GPT Audio",
      "description": "Speech generation model for controllable voice, narration, and audio delivery",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2.5,
        "outputPerMillionTokens": 10
      }
    },
    "openai/gpt-audio-mini": {
      "displayName": "GPT Audio Mini",
      "description": "Speech generation model for controllable voice, narration, and audio delivery",
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.4
      }
    },
    "openai/gpt-chat-latest": {
      "displayName": "GPT Chat Latest",
      "description": "Chat-tuned GPT model for conversational assistance, writing, and tool workflows",
      "contextWindow": 400000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-05-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 30,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "openai/gpt-oss-120b": {
      "displayName": "GPT OSS 120B",
      "description": "Open GPT reasoning model for self-hosted agents and controllable deployments",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2025-08-05",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.037,
        "outputPerMillionTokens": 0.17
      }
    },
    "openai/gpt-oss-20b": {
      "displayName": "GPT OSS 20B",
      "description": "Open-weight GPT model for self-hosted reasoning and instruction-following workloads",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2025-08-05",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.03,
        "outputPerMillionTokens": 0.13,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "openai/gpt-oss-safeguard-20b": {
      "displayName": "GPT OSS Safeguard 20B",
      "description": "Safety model for policy screening, moderation, and risk-aware routing workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2025-10-29",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.3,
        "cacheReadPerMillionTokens": 0.0375
      }
    },
    "openai/o1": {
      "displayName": "o1",
      "description": "O-series reasoning model for hard analysis, math, coding, and planning",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2024-12-05",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 15,
        "outputPerMillionTokens": 60,
        "cacheReadPerMillionTokens": 7.5
      }
    },
    "openai/o1-pro": {
      "displayName": "o1-pro",
      "description": "O-series reasoning model for hard analysis, math, coding, and planning",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-09",
      "structuredOutput": true,
      "lastUpdated": "2025-03-19",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 150,
        "outputPerMillionTokens": 600
      }
    },
    "openai/o3": {
      "displayName": "o3",
      "description": "Deliberate o-series reasoner for hard math, coding, and multi-step analysis",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-04-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 8,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "openai/o3-mini": {
      "displayName": "o3-mini",
      "description": "Smaller o-series reasoner for economical coding, math, and planning tasks",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-01-29",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.55
      }
    },
    "openai/o3-mini-high": {
      "displayName": "o3 Mini High",
      "description": "O-series reasoning model for hard analysis, math, coding, and planning",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "high": "high"
      },
      "knowledgeCutoff": "2023-10-31",
      "structuredOutput": true,
      "lastUpdated": "2025-02-12",
      "modalities": {
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.55
      }
    },
    "openai/o3-pro": {
      "displayName": "o3-pro",
      "description": "High-effort o3 tier for difficult technical reasoning and careful answers",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-06-10",
      "modalities": {
        "input": [
          "text",
          "pdf",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 20,
        "outputPerMillionTokens": 80
      }
    },
    "openai/o4-mini": {
      "displayName": "o4-mini",
      "description": "Fast o-series model for compact reasoning, coding, and tool use",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-05",
      "structuredOutput": true,
      "lastUpdated": "2025-04-16",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.275
      }
    },
    "openai/o4-mini-high": {
      "displayName": "o4 Mini High",
      "description": "O-series reasoning model for hard analysis, math, coding, and planning",
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "high": "high"
      },
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-04-16",
      "modalities": {
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.1,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.275
      }
    },
    "openrouter/auto": {
      "displayName": "Auto Router",
      "description": "Image model for prompt-driven generation, editing, and visual design workflows",
      "contextWindow": 2000000,
      "maxOutputTokens": 2000000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2023-11-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "pdf",
          "video"
        ],
        "output": [
          "text",
          "image"
        ]
      }
    },
    "openrouter/bodybuilder": {
      "displayName": "Body Builder (beta)",
      "description": "Preview model for early access evaluation, prototyping, and compatibility testing",
      "contextWindow": 128000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-12-05",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "openrouter/free": {
      "displayName": "Free Models Router",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 200000,
      "maxInputTokens": 200000,
      "maxOutputTokens": 8000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-01",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "openrouter/fusion": {
      "displayName": "Fusion",
      "description": "General-purpose chat model for instruction following, writing, and analysis",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "openrouter/pareto-code": {
      "displayName": "Pareto Code Router",
      "description": "Coding model for repository understanding, refactors, and agentic engineering tasks",
      "contextWindow": 2000000,
      "maxOutputTokens": 200000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-04-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "perceptron/perceptron-mk1": {
      "displayName": "Perceptron Mk1",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-05-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 1.5
      }
    },
    "perplexity/sonar": {
      "displayName": "Sonar",
      "description": "Sonar search model for current answers, retrieval, and citation-backed chat",
      "contextWindow": 127072,
      "maxOutputTokens": 114364,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-01-27",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 1
      }
    },
    "perplexity/sonar-deep-research": {
      "displayName": "Sonar Deep Research",
      "description": "Sonar search model for current answers, retrieval, and citation-backed chat",
      "contextWindow": 128000,
      "maxOutputTokens": 115200,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-03-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 8
      }
    },
    "perplexity/sonar-pro": {
      "displayName": "Sonar Pro",
      "description": "Advanced Sonar search model for deeper research and cited synthesis",
      "contextWindow": 200000,
      "maxOutputTokens": 8000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-03-07",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15
      }
    },
    "perplexity/sonar-pro-search": {
      "displayName": "Sonar Pro Search",
      "description": "Advanced Sonar search model for deeper research and cited synthesis",
      "contextWindow": 200000,
      "maxOutputTokens": 8000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-10-30",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 3,
        "outputPerMillionTokens": 15
      }
    },
    "perplexity/sonar-reasoning-pro": {
      "displayName": "Sonar Reasoning Pro",
      "description": "Web-grounded reasoning model for multi-step research and cited answers",
      "contextWindow": 128000,
      "maxOutputTokens": 115200,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-03-07",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 8
      }
    },
    "poolside/laguna-s-2.1": {
      "displayName": "Laguna S 2.1",
      "description": "Reasoning model for deliberate analysis, multi-step problem solving, and tool use",
      "contextWindow": 1048576,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.09,
        "outputPerMillionTokens": 0.18,
        "cacheReadPerMillionTokens": 0.009
      }
    },
    "poolside/laguna-s-2.1:free": {
      "displayName": "Laguna S 2.1 (free)",
      "description": "Free provider route for experiments, demos, and cost-sensitive chat workloads",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "poolside/laguna-xs-2.1": {
      "displayName": "Laguna XS 2.1",
      "description": "Agentic coding model from Poolside in the XS size class for local deployment",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-02",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.06,
        "outputPerMillionTokens": 0.12,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "poolside/laguna-xs-2.1:free": {
      "displayName": "Laguna XS 2.1 (free)",
      "description": "Free provider route for experiments, demos, and cost-sensitive chat workloads",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-02",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "qwen/qwen-2.5-72b-instruct": {
      "displayName": "Qwen2.5 72B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2024-09-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.36,
        "outputPerMillionTokens": 0.4
      }
    },
    "qwen/qwen-2.5-7b-instruct": {
      "displayName": "Qwen2.5 7B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 32768,
      "maxOutputTokens": 29491,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2024-10-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.2
      }
    },
    "qwen/qwen-2.5-coder-32b-instruct": {
      "displayName": "Qwen2.5 Coder 32B Instruct",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 32768,
      "maxOutputTokens": 29491,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": false,
      "lastUpdated": "2024-11-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.66,
        "outputPerMillionTokens": 1
      }
    },
    "qwen/qwen-plus": {
      "displayName": "Qwen Plus",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04",
      "structuredOutput": true,
      "lastUpdated": "2025-09-11",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.26,
        "outputPerMillionTokens": 0.78,
        "cacheReadPerMillionTokens": 0.052,
        "cacheWritePerMillionTokens": 0.325
      }
    },
    "qwen/qwen-plus-2025-07-28": {
      "displayName": "Qwen Plus 0728",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 1000000,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-08",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.26,
        "outputPerMillionTokens": 0.78
      }
    },
    "qwen/qwen2.5-vl-72b-instruct": {
      "displayName": "Qwen2.5 VL 72B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 128000,
      "maxOutputTokens": 115200,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-02-01",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.8,
        "outputPerMillionTokens": 1,
        "cacheReadPerMillionTokens": 0.4
      }
    },
    "qwen/qwen3-14b": {
      "displayName": "Qwen3 14B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-04-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2275,
        "outputPerMillionTokens": 0.91
      }
    },
    "qwen/qwen3-235b-a22b": {
      "displayName": "Qwen3 235B-A22B",
      "description": "Large open Qwen MoE for multilingual reasoning, coding, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": false,
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.455,
        "outputPerMillionTokens": 1.82
      }
    },
    "qwen/qwen3-235b-a22b-2507": {
      "displayName": "Qwen3 235B A22B Instruct 2507",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-07-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.0875,
        "outputPerMillionTokens": 0.35,
        "cacheReadPerMillionTokens": 0.0175
      }
    },
    "qwen/qwen3-235b-a22b-thinking-2507": {
      "displayName": "Qwen3 235B A22B Thinking 2507",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-06-30",
      "structuredOutput": false,
      "lastUpdated": "2025-07-25",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.23,
        "outputPerMillionTokens": 2.3
      }
    },
    "qwen/qwen3-30b-a3b": {
      "displayName": "Qwen3 30B A3B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-04-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.12,
        "outputPerMillionTokens": 0.5
      }
    },
    "qwen/qwen3-30b-a3b-instruct-2507": {
      "displayName": "Qwen3 30B A3B Instruct 2507",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-07-29",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.09,
        "outputPerMillionTokens": 0.3
      }
    },
    "qwen/qwen3-30b-a3b-thinking-2507": {
      "displayName": "Qwen3 30B A3B Thinking 2507",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 81920,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-06-30",
      "structuredOutput": false,
      "lastUpdated": "2025-08-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 2.4
      }
    },
    "qwen/qwen3-32b": {
      "displayName": "Qwen3 32B",
      "description": "Dense open Qwen model for self-hosted chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.08,
        "outputPerMillionTokens": 0.28
      }
    },
    "qwen/qwen3-8b": {
      "displayName": "Qwen3 8B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": false,
      "lastUpdated": "2025-04-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.117,
        "outputPerMillionTokens": 0.455
      }
    },
    "qwen/qwen3-coder": {
      "displayName": "Qwen3 Coder 480B A35B",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "qwen/qwen3-coder-30b-a3b-instruct": {
      "displayName": "Qwen3-Coder 30B-A3B Instruct",
      "description": "Smaller Qwen coder for efficient local agents and repo-level fixes",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-04",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.07,
        "outputPerMillionTokens": 0.28
      }
    },
    "qwen/qwen3-coder-flash": {
      "displayName": "Qwen3 Coder Flash",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": false,
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.195,
        "outputPerMillionTokens": 0.975,
        "cacheReadPerMillionTokens": 0.039,
        "cacheWritePerMillionTokens": 0.24375
      }
    },
    "qwen/qwen3-coder-next": {
      "displayName": "Qwen3 Coder Next",
      "description": "Qwen coding model for software agents, repository edits, and code reasoning",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-09",
      "structuredOutput": true,
      "lastUpdated": "2026-02-03",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.12,
        "outputPerMillionTokens": 0.8,
        "cacheReadPerMillionTokens": 0.07
      }
    },
    "qwen/qwen3-coder-plus": {
      "displayName": "Qwen3 Coder Plus",
      "description": "Hosted Qwen coder for software agents, repo edits, and long-context code",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-07-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.65,
        "outputPerMillionTokens": 3.25,
        "cacheReadPerMillionTokens": 0.13,
        "cacheWritePerMillionTokens": 0.8125
      }
    },
    "qwen/qwen3-max": {
      "displayName": "Qwen3 Max",
      "description": "Flagship Qwen3 model for coding agents, complex reasoning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.78,
        "outputPerMillionTokens": 3.9,
        "cacheReadPerMillionTokens": 0.156,
        "cacheWritePerMillionTokens": 0.975
      }
    },
    "qwen/qwen3-max-thinking": {
      "displayName": "Qwen3 Max Thinking",
      "description": "Qwen reasoning model for deliberate problem solving, math, and coding",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.78,
        "outputPerMillionTokens": 3.9
      }
    },
    "qwen/qwen3-next-80b-a3b-instruct": {
      "displayName": "Qwen3-Next 80B-A3B Instruct",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.09,
        "outputPerMillionTokens": 1.1
      }
    },
    "qwen/qwen3-next-80b-a3b-thinking": {
      "displayName": "Qwen3-Next 80B-A3B (Thinking)",
      "description": "Efficient Qwen thinking model for local reasoning, math, and coding agents",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-09",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 1.2
      }
    },
    "qwen/qwen3-vl-235b-a22b-instruct": {
      "displayName": "Qwen3 VL 235B A22B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.21,
        "outputPerMillionTokens": 1.9,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "qwen/qwen3-vl-235b-a22b-thinking": {
      "displayName": "Qwen3 VL 235B A22B Thinking",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-09-23",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 4
      }
    },
    "qwen/qwen3-vl-30b-a3b-instruct": {
      "displayName": "Qwen3 VL 30B A3B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-10-06",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6
      }
    },
    "qwen/qwen3-vl-30b-a3b-thinking": {
      "displayName": "Qwen3 VL 30B A3B Thinking",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-10-06",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 2.4
      }
    },
    "qwen/qwen3-vl-32b-instruct": {
      "displayName": "Qwen3 VL 32B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-10-23",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.104,
        "outputPerMillionTokens": 0.416
      }
    },
    "qwen/qwen3-vl-8b-instruct": {
      "displayName": "Qwen3 VL 8B Instruct",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-10-14",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.117,
        "outputPerMillionTokens": 0.455
      }
    },
    "qwen/qwen3-vl-8b-thinking": {
      "displayName": "Qwen3 VL 8B Thinking",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2025-10-14",
      "modalities": {
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.18,
        "outputPerMillionTokens": 2.1
      }
    },
    "qwen/qwen3.5-122b-a10b": {
      "displayName": "Qwen3.5 122B-A10B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.26,
        "outputPerMillionTokens": 2.08
      }
    },
    "qwen/qwen3.5-27b": {
      "displayName": "Qwen3.5 27B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.195,
        "outputPerMillionTokens": 1.56
      }
    },
    "qwen/qwen3.5-35b-a3b": {
      "displayName": "Qwen3.5 35B-A3B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3125,
        "outputPerMillionTokens": 1.25,
        "cacheReadPerMillionTokens": 0.15625
      }
    },
    "qwen/qwen3.5-397b-a17b": {
      "displayName": "Qwen3.5 397B-A17B",
      "description": "Large open Qwen multimodal MoE for visual agents and long technical tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.55,
        "outputPerMillionTokens": 3.5,
        "cacheReadPerMillionTokens": 0.225
      }
    },
    "qwen/qwen3.5-9b": {
      "displayName": "Qwen3.5 9B",
      "description": "Qwen instruction model for multilingual chat, reasoning, and tool use",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-23",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.15
      }
    },
    "qwen/qwen3.5-flash-02-23": {
      "displayName": "Qwen3.5-Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-25",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.065,
        "outputPerMillionTokens": 0.26
      }
    },
    "qwen/qwen3.5-plus-02-15": {
      "displayName": "Qwen3.5 Plus 2026-02-15",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2026-02-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.26,
        "outputPerMillionTokens": 1.56
      }
    },
    "qwen/qwen3.5-plus-20260420": {
      "displayName": "Qwen3.5 Plus 2026-04-20",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 1.8,
        "cacheWritePerMillionTokens": 0.375
      }
    },
    "qwen/qwen3.6-27b": {
      "displayName": "Qwen3.6 27B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-22",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.03
      }
    },
    "qwen/qwen3.6-35b-a3b": {
      "displayName": "Qwen3.6 35B-A3B",
      "description": "Open multimodal Qwen MoE for local agents that need vision, audio, and code",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.9,
        "cacheReadPerMillionTokens": 0.05
      }
    },
    "qwen/qwen3.6-flash": {
      "displayName": "Qwen3.6 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-27",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1875,
        "outputPerMillionTokens": 1.125,
        "cacheWritePerMillionTokens": 0.234375
      }
    },
    "qwen/qwen3.6-max-preview": {
      "displayName": "Qwen3.6 Max Preview",
      "description": "Flagship Qwen model for complex reasoning, coding, and agentic workflows",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2026-04-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.027,
        "outputPerMillionTokens": 6.162,
        "cacheWritePerMillionTokens": 1.28375
      }
    },
    "qwen/qwen3.6-plus": {
      "displayName": "Qwen3.6 Plus",
      "description": "Earlier Qwen multimodal workhorse for million-token agent and document tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2026-04-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.325,
        "outputPerMillionTokens": 1.95,
        "cacheWritePerMillionTokens": 0.40625
      }
    },
    "qwen/qwen3.7-flash": {
      "displayName": "Qwen3.7 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxInputTokens": 991000,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-07-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.03,
        "outputPerMillionTokens": 0.13,
        "cacheReadPerMillionTokens": 0.006,
        "cacheWritePerMillionTokens": 0.038
      }
    },
    "qwen/qwen3.7-max": {
      "displayName": "Qwen3.7 Max",
      "description": "Qwen frontier model tuned for agent frameworks, coding assistants, and long tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-05-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.475,
        "outputPerMillionTokens": 4.425,
        "cacheReadPerMillionTokens": 0.295,
        "cacheWritePerMillionTokens": 1.84375
      }
    },
    "qwen/qwen3.7-plus": {
      "displayName": "Qwen3.7 Plus",
      "description": "Multimodal Qwen workhorse for long-context agents, visual inputs, and coding",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2026-06-02",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.32,
        "outputPerMillionTokens": 1.28,
        "cacheReadPerMillionTokens": 0.064,
        "cacheWritePerMillionTokens": 0.4
      }
    },
    "qwen/qwen3.8-2.4t-a95b": {
      "displayName": "Qwen3.8 2.4T A95B",
      "description": "Open-weight sparse MoE (2.4T total, 95B active), the open-weight twin of Qwen3.8 Max for coding, research, complex reasoning, and agentic workflows",
      "contextWindow": 1048576,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.25
      }
    },
    "qwen/qwen3.8-27b": {
      "displayName": "Qwen3.8 27B",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.214,
        "outputPerMillionTokens": 2.55,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "qwen/qwen3.8-flash": {
      "displayName": "Qwen3.8 Flash",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.47,
        "cacheReadPerMillionTokens": 0.016,
        "cacheWritePerMillionTokens": 0.2
      }
    },
    "qwen/qwen3.8-max-0902": {
      "displayName": "Qwen3.8 Max 0902",
      "description": "Qwen vision-language model for visual reasoning, documents, and agent tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-02",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.25,
        "cacheWritePerMillionTokens": 2.5
      }
    },
    "rekaai/reka-edge": {
      "displayName": "Reka Edge",
      "description": "Multimodal model for analyzing text, images, documents, and rich media",
      "contextWindow": 16384,
      "maxOutputTokens": 14745,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-03-20",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.1
      }
    },
    "rekaai/reka-flash-3": {
      "displayName": "Reka Flash 3",
      "description": "Efficient model for low-latency assistance, extraction, and routine automation",
      "contextWindow": 65536,
      "maxOutputTokens": 58982,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01-31",
      "structuredOutput": true,
      "lastUpdated": "2025-03-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.2
      }
    },
    "relace/relace-apply-3": {
      "displayName": "Relace Apply 3",
      "description": "General-purpose chat model for instruction following, writing, and analysis",
      "contextWindow": 256000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-09-26",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.85,
        "outputPerMillionTokens": 1.25
      }
    },
    "relace/relace-search": {
      "displayName": "Relace Search",
      "description": "Tool-capable chat model for instruction following and agentic application workflows",
      "contextWindow": 256000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2025-12-08",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 3
      }
    },
    "sakana/fugu-max": {
      "displayName": "Fugu Max",
      "description": "Multi-agent model for routing expert agents across complex analytical tasks",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-09-11",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.25
      }
    },
    "sakana/fugu-ultra": {
      "displayName": "Fugu Ultra",
      "description": "Quality-first multi-agent model for hard research, analysis, and competitions",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-15",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 30,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "sakana/fugu-ultra-v2": {
      "displayName": "Fugu Ultra v2",
      "description": "Quality-first multi-agent model for hard research, analysis, and competitions",
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "xhigh",
        "max"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "xhigh": "xhigh",
        "max": "max"
      },
      "knowledgeCutoff": "2026-08-28",
      "structuredOutput": true,
      "lastUpdated": "2026-09-11",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 5,
        "outputPerMillionTokens": 30,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "sakana/sakana-namazu": {
      "displayName": "Sakana Namazu",
      "description": "Multi-agent model for routing expert agents across complex analytical tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-03",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.95,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "sao10k/l3-lunaris-8b": {
      "displayName": "Llama 3 8B Lunaris",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 8192,
      "maxOutputTokens": 7372,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-08-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.04,
        "outputPerMillionTokens": 0.05
      }
    },
    "sao10k/l3.1-euryale-70b": {
      "displayName": "Llama 3.1 Euryale 70B v2.2",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-08-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.85,
        "outputPerMillionTokens": 0.85
      }
    },
    "sao10k/l3.3-euryale-70b": {
      "displayName": "Llama 3.3 Euryale 70B",
      "description": "Open Llama instruction model for multilingual chat, reasoning, and coding",
      "contextWindow": 131072,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-12-31",
      "structuredOutput": true,
      "lastUpdated": "2024-12-18",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.65,
        "outputPerMillionTokens": 0.75
      }
    },
    "stepfun/step-3.5-flash": {
      "displayName": "Step 3.5 Flash",
      "description": "StepFun flash lane for quick multimodal reasoning and coding assistance",
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-01",
      "structuredOutput": false,
      "lastUpdated": "2026-02-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.1,
        "outputPerMillionTokens": 0.3
      }
    },
    "stepfun/step-3.7-flash": {
      "displayName": "Step 3.7 Flash",
      "description": "Newer StepFun flash model for faster agents, coding, and multimodal prompts",
      "contextWindow": 262144,
      "maxInputTokens": 256000,
      "maxOutputTokens": 230400,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "knowledgeCutoff": "2026-03-01",
      "structuredOutput": true,
      "lastUpdated": "2026-05-29",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.2,
        "outputPerMillionTokens": 1.15,
        "cacheReadPerMillionTokens": 0.04
      }
    },
    "tencent/hunyuan-a13b-instruct": {
      "displayName": "Hunyuan A13B Instruct",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-03-31",
      "structuredOutput": true,
      "lastUpdated": "2025-07-08",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.14,
        "outputPerMillionTokens": 0.57
      }
    },
    "tencent/hy-mt2-1.8b": {
      "displayName": "Hy-MT2-1.8B",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 8192,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-08-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.044,
        "outputPerMillionTokens": 0.177
      }
    },
    "tencent/hy-mt2-30b-a3b": {
      "displayName": "Hy-MT2-30B-A3B",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 8192,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.074,
        "outputPerMillionTokens": 0.295
      }
    },
    "tencent/hy-mt2-7b": {
      "displayName": "Hy-MT2-7B",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 8192,
      "maxOutputTokens": 4096,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.074,
        "outputPerMillionTokens": 0.295
      }
    },
    "tencent/hy3": {
      "displayName": "Hy3",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 262144,
      "maxInputTokens": 192000,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-06",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.132,
        "outputPerMillionTokens": 0.528,
        "cacheReadPerMillionTokens": 0.033
      }
    },
    "tencent/hy3-preview": {
      "displayName": "Hy3 preview",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 262144,
      "maxOutputTokens": 235929,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "high": "high"
      },
      "structuredOutput": false,
      "lastUpdated": "2026-04-20",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.18,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.06
      }
    },
    "tencent/hy4-preview": {
      "displayName": "Hy4 preview",
      "description": "Tencent Hy reasoning model for coding, instruction following, and agent tasks",
      "contextWindow": 1048576,
      "maxOutputTokens": 64000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.834,
        "outputPerMillionTokens": 2.501,
        "cacheReadPerMillionTokens": 0.042
      }
    },
    "thedrummer/cydonia-24b-v4.1": {
      "displayName": "Cydonia 24B V4.1",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04-30",
      "structuredOutput": true,
      "lastUpdated": "2025-09-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 0.5,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "thedrummer/skyfall-36b-v2": {
      "displayName": "Skyfall 36B V2",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 32768,
      "maxOutputTokens": 29491,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-06-30",
      "structuredOutput": true,
      "lastUpdated": "2025-03-10",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.55,
        "outputPerMillionTokens": 0.8,
        "cacheReadPerMillionTokens": 0.25
      }
    },
    "thedrummer/unslopnemo-12b": {
      "displayName": "UnslopNemo 12B",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 1024000,
      "maxOutputTokens": 819200,
      "capabilities": {
        "tools": true,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-04-30",
      "structuredOutput": true,
      "lastUpdated": "2024-11-08",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 0.4
      }
    },
    "thinkingmachines/inkling": {
      "displayName": "Inkling",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 1048576,
      "maxOutputTokens": 471859,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": false,
      "lastUpdated": "2026-07-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 4.05,
        "cacheReadPerMillionTokens": 0.17
      }
    },
    "thinkingmachines/inkling-small": {
      "displayName": "Inkling Small",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 1048576,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": false,
      "lastUpdated": "2026-07-30",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.45,
        "outputPerMillionTokens": 1.2,
        "cacheReadPerMillionTokens": 0.1
      }
    },
    "thinkingmachines/inkling-small:free": {
      "displayName": "Inkling Small (free)",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 1048576,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": false,
      "lastUpdated": "2026-07-30",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "thinkingmachines/inkling:free": {
      "displayName": "Inkling (free)",
      "description": "Multimodal reasoning model for visual analysis, planning, and tool use",
      "contextWindow": 1048576,
      "maxOutputTokens": 262144,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [
        "minimal",
        "low",
        "medium",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "minimal": "minimal",
        "low": "low",
        "medium": "medium",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": false,
      "lastUpdated": "2026-07-15",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0,
        "outputPerMillionTokens": 0
      }
    },
    "undi95/remm-slerp-l2-13b": {
      "displayName": "ReMM SLERP 13B",
      "description": "Open-weight instruction model for adaptable chat and self-hosted production workloads",
      "contextWindow": 6144,
      "maxOutputTokens": 5529,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2023-06-30",
      "structuredOutput": true,
      "lastUpdated": "2023-07-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.35,
        "outputPerMillionTokens": 0.65
      }
    },
    "upstage/solar-pro-3": {
      "displayName": "Solar Pro 3",
      "description": "Flagship model for demanding analysis, coding, and production agent workflows",
      "contextWindow": 131072,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-01-27",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.15,
        "outputPerMillionTokens": 0.6,
        "cacheReadPerMillionTokens": 0.015
      }
    },
    "upstage/solar-pro4": {
      "displayName": "Solar Pro 4",
      "description": "Flagship model for demanding analysis, coding, and production agent workflows",
      "contextWindow": 524288,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-08-10",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.09,
        "outputPerMillionTokens": 0.36,
        "cacheReadPerMillionTokens": 0.018
      }
    },
    "writer/palmyra-x5": {
      "displayName": "Palmyra X5",
      "description": "General-purpose chat model for instruction following, writing, and analysis",
      "contextWindow": 1040000,
      "maxOutputTokens": 8192,
      "capabilities": {
        "tools": false,
        "reasoning": false,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-01-21",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 6
      }
    },
    "x-ai/grok-4.20": {
      "displayName": "Grok 4.20",
      "description": "Grok model for agentic tool use, reasoning, coding, and live assistance",
      "contextWindow": 2000000,
      "maxOutputTokens": 1800000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-09-01",
      "structuredOutput": true,
      "lastUpdated": "2026-03-31",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "x-ai/grok-4.20-multi-agent": {
      "displayName": "Grok 4.20 Multi-Agent",
      "description": "Grok model for agentic tool use, reasoning, coding, and live assistance",
      "contextWindow": 2000000,
      "maxOutputTokens": 1800000,
      "capabilities": {
        "tools": false,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2025-09-01",
      "structuredOutput": true,
      "lastUpdated": "2026-03-31",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "x-ai/grok-4.3": {
      "displayName": "Grok 4.3",
      "description": "xAI's default Grok for chat, coding, agentic tools, and lower hallucination risk",
      "contextWindow": 1000000,
      "maxOutputTokens": 900000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "off": "none",
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-04-17",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.25,
        "outputPerMillionTokens": 2.5,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "x-ai/grok-4.5": {
      "displayName": "Grok 4.5",
      "description": "xAI's Grok model for chat, coding, agentic tools, and lower hallucination risk",
      "contextWindow": 500000,
      "maxOutputTokens": 450000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-07-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.3
      }
    },
    "x-ai/grok-4.6": {
      "displayName": "Grok 4.6",
      "description": "Grok model for agentic tool use, reasoning, coding, and live assistance",
      "contextWindow": 500000,
      "maxOutputTokens": 450000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "medium": "medium",
        "high": "high",
        "xhigh": "xhigh"
      },
      "knowledgeCutoff": "2026-02-01",
      "structuredOutput": true,
      "lastUpdated": "2026-08-12",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 2,
        "outputPerMillionTokens": 6,
        "cacheReadPerMillionTokens": 0.5
      }
    },
    "x-ai/grok-build-0.1": {
      "displayName": "Grok Build 0.1",
      "description": "Fast Grok coding model tuned for agentic engineering and iterative edits",
      "contextWindow": 256000,
      "maxOutputTokens": 230400,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-16",
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.2
      }
    },
    "xiaomi/mimo-v2.5": {
      "displayName": "MiMo-V2.5",
      "description": "Open MiMo model for multimodal coding agents and long-context automation",
      "contextWindow": 1050000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": true
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-12",
      "structuredOutput": true,
      "lastUpdated": "2026-04-22",
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.14,
        "outputPerMillionTokens": 0.28,
        "cacheReadPerMillionTokens": 0.0028
      }
    },
    "xiaomi/mimo-v2.5-pro": {
      "displayName": "MiMo-V2.5-Pro",
      "description": "Stronger MiMo Pro tier for multimodal reasoning and coding-agent execution",
      "contextWindow": 1050000,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2024-12",
      "structuredOutput": true,
      "lastUpdated": "2026-04-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.435,
        "outputPerMillionTokens": 0.87,
        "cacheReadPerMillionTokens": 0.0036
      }
    },
    "z-ai/glm-4.5": {
      "displayName": "GLM-4.5",
      "description": "Hybrid-reasoning GLM release that made the 4.5 line broadly useful",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": false,
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2.2,
        "cacheReadPerMillionTokens": 0.11
      }
    },
    "z-ai/glm-4.5-air": {
      "displayName": "GLM-4.5-Air",
      "description": "Lighter GLM-4.5 variant for fast coding assistance and cheaper agents",
      "contextWindow": 131072,
      "maxOutputTokens": 98304,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": false,
      "lastUpdated": "2025-07-28",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.13,
        "outputPerMillionTokens": 0.85,
        "cacheReadPerMillionTokens": 0.025
      }
    },
    "z-ai/glm-4.5v": {
      "displayName": "GLM-4.5V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 65536,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": false,
      "lastUpdated": "2025-08-11",
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 1.8,
        "cacheReadPerMillionTokens": 0.11
      }
    },
    "z-ai/glm-4.6": {
      "displayName": "GLM-4.6",
      "description": "Late GLM-4 workhorse for coding agents, reasoning, and structured tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 16384,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-09-30",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.43,
        "outputPerMillionTokens": 1.75,
        "cacheReadPerMillionTokens": 0.08
      }
    },
    "z-ai/glm-4.6v": {
      "displayName": "GLM-4.6V",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": false,
      "lastUpdated": "2025-12-08",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.3,
        "outputPerMillionTokens": 0.9,
        "cacheReadPerMillionTokens": 0.055
      }
    },
    "z-ai/glm-4.7": {
      "displayName": "GLM-4.7",
      "description": "Mature GLM model for dependable coding, reasoning, and structured agent tasks",
      "contextWindow": 204800,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2025-12-22",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.4,
        "outputPerMillionTokens": 1.75,
        "cacheReadPerMillionTokens": 0.08
      }
    },
    "z-ai/glm-4.7-flash": {
      "displayName": "GLM-4.7-Flash",
      "description": "Budget GLM lane for fast coding help, routing, and everyday automation",
      "contextWindow": 200000,
      "maxOutputTokens": 117964,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "knowledgeCutoff": "2025-04",
      "structuredOutput": true,
      "lastUpdated": "2026-01-19",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.0605,
        "outputPerMillionTokens": 0.4
      }
    },
    "z-ai/glm-5": {
      "displayName": "GLM-5",
      "description": "General GLM flagship for coding, analysis, and tool-heavy engineering workflows",
      "contextWindow": 204800,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-02-12",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 1.92,
        "cacheReadPerMillionTokens": 0.12
      }
    },
    "z-ai/glm-5-turbo": {
      "displayName": "GLM-5-Turbo",
      "description": "Faster GLM-5 lane for coding agents that need lower latency",
      "contextWindow": 202752,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-03-16",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.2,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.24
      }
    },
    "z-ai/glm-5.1": {
      "displayName": "GLM-5.1",
      "description": "Strong GLM coding model for agentic engineering, terminals, and repository generation",
      "contextWindow": 204800,
      "maxOutputTokens": 128000,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": true,
      "lastUpdated": "2026-04-07",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.966,
        "outputPerMillionTokens": 3.036,
        "cacheReadPerMillionTokens": 0.1794
      }
    },
    "z-ai/glm-5.2": {
      "displayName": "GLM-5.2",
      "description": "Open flagship GLM for long-horizon coding agents and million-token context work",
      "contextWindow": 1048576,
      "maxOutputTokens": 182476,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "high",
        "xhigh"
      ],
      "thinkingLevelMap": {
        "high": "high",
        "xhigh": "xhigh"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-06-13",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.6,
        "outputPerMillionTokens": 2,
        "cacheReadPerMillionTokens": 0.15
      }
    },
    "z-ai/glm-5.3": {
      "displayName": "GLM-5.3",
      "description": "Flagship GLM model for hybrid reasoning, coding, and agentic engineering",
      "contextWindow": 1310720,
      "maxOutputTokens": 943718,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": false,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-14",
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.4,
        "outputPerMillionTokens": 4.4,
        "cacheReadPerMillionTokens": 0.26
      }
    },
    "z-ai/glm-5.3-flash": {
      "displayName": "GLM-5.3-Flash",
      "description": "GLM vision model for visual reasoning, documents, and multimodal agents",
      "contextWindow": 1310720,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [
        "low",
        "high",
        "max"
      ],
      "thinkingLevelMap": {
        "low": "low",
        "high": "high",
        "max": "max"
      },
      "structuredOutput": true,
      "lastUpdated": "2026-08-26",
      "modalities": {
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 0.075,
        "outputPerMillionTokens": 0.25,
        "cacheReadPerMillionTokens": 0.015
      }
    },
    "z-ai/glm-5v-turbo": {
      "displayName": "GLM-5V-Turbo",
      "description": "Fast GLM vision model for screenshots, documents, and multimodal agent tasks",
      "contextWindow": 202752,
      "maxOutputTokens": 131072,
      "capabilities": {
        "tools": true,
        "reasoning": true,
        "streaming": true,
        "vision": true,
        "audio": false
      },
      "reasoningEfforts": [],
      "structuredOutput": false,
      "lastUpdated": "2026-04-01",
      "modalities": {
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pricing": {
        "inputPerMillionTokens": 1.2,
        "outputPerMillionTokens": 4,
        "cacheReadPerMillionTokens": 0.24
      }
    }
  }
}
;

export const GENERATED_MODELS_DEV_PROVIDER_ALIASES: Record<string, string> =
{
  "claude-subscription": "anthropic",
  "openai-codex": "openai"
}
;

export const GENERATED_MODELS_DEV_METADATA_ENDPOINTS: Record<string, string> =
{
  "https://api.deepseek.com": "deepseek",
  "https://api.deepseek.com/v1": "deepseek",
  "https://api.openai.com/v1": "openai",
  "https://api.anthropic.com": "anthropic",
  "https://api.anthropic.com/v1": "anthropic",
  "https://chatgpt.com/backend-api/codex": "openai-codex",
  "https://generativelanguage.googleapis.com/v1beta/openai": "gemini",
  "https://generativelanguage.googleapis.com/v1beta": "gemini",
  "https://api.moonshot.ai/v1": "kimi",
  "https://api.moonshot.cn/v1": "kimi-cn",
  "https://api.kimi.com/coding": "kimi-coding",
  "https://api.kimi.com/coding/v1": "kimi-coding",
  "https://dashscope.aliyuncs.com/compatible-mode/v1": "qwen",
  "https://dashscope-intl.aliyuncs.com/compatible-mode/v1": "qwen-international",
  "https://api.z.ai/api/paas/v4": "zai",
  "https://api.z.ai/api/coding/paas/v4": "zai-coding-plan",
  "https://open.bigmodel.cn/api/paas/v4": "zhipu",
  "https://open.bigmodel.cn/api/coding/paas/v4": "zhipu-coding-plan",
  "https://open.bigmodel.cn/api/anthropic": "zhipu-coding-plan",
  "https://open.bigmodel.cn/api/v1": "zhipu-coding-plan",
  "https://openrouter.ai/api/v1": "openrouter"
}
;

export const GENERATED_MODELS_DEV_CATALOG_PROVIDERS: readonly string[] =
[
  "deepseek",
  "openai",
  "anthropic",
  "gemini",
  "kimi",
  "qwen",
  "zai",
  "openrouter"
]
;
