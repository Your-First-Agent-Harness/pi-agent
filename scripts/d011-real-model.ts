/**
 * D11 Demo：真实模型 hello world（手动执行，不进 CI）。
 *
 * 运行方式：cp .env.example .env 并填入 PI_MODEL_API_KEY，然后
 *   node --env-file-if-exists=.env --import tsx scripts/d011-real-model.ts
 *
 * 无 key 时安全跳过并打印配置指引，退出码 0，保证流水线不会误失败。
 */

import { loadConfig } from "../src/core/config.ts";
import { createConfigModel, resolveDemoConfig } from "../src/ai/model-factory.ts";
import { OpenAICompatibleProvider } from "../src/ai/openai-compatible.ts";
import { textOf, userTextMessage } from "../src/ai/types.ts";

async function main(): Promise<void> {
  const demo = resolveDemoConfig(process.env);
  if (!demo) {
    console.log("[d011] skipped: PI_MODEL_API_KEY 未设置。复制 .env.example 为 .env 并填入密钥后重试。");
    return;
  }

  const config = loadConfig(process.env);
  const provider = new OpenAICompatibleProvider({
    model: createConfigModel(config),
    apiKey: demo.apiKey,
  });
  const messages = [userTextMessage("用一句中文回答：你好，请自我介绍。")];

  const completeStart = Date.now();
  const completeReply = await provider.complete(messages);
  const completeMs = Date.now() - completeStart;
  console.log(`[d011] complete()  ${completeMs}ms -> ${textOf(completeReply)}`);

  const streamStart = Date.now();
  const stream = provider.stream(messages);
  let chunks = 0;
  for await (const event of stream) {
    if (event.type === "text_delta") {
      chunks += 1;
    }
  }
  const streamed = await stream.result();
  const streamMs = Date.now() - streamStart;
  console.log(
    `[d011] stream()    ${streamMs}ms, ${chunks} 个 delta -> ${textOf(streamed)}`,
  );
}

void main();
