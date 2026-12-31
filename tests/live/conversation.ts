import { build } from "../../server/app.ts";
import { settings, type Config } from "../../server/limits.ts";
import { model, provider } from "../../server/agent.ts";

export async function converse(questions: string[], config: Config) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw Error("Set OPENAI_API_KEY");
  const app = build(config, provider(key), false);
  const headers = { origin: config.origin };
  const base = "/agent/v1/sessions";
  const turns: { question: string; answer: string }[] = [];
  try {
    const session = await app.inject({ method: "POST", url: base, headers });
    if (session.statusCode !== 201) throw Error(session.body);
    const { sessionId, greeting } = session.json();
    console.log(model, greeting);
    for (const question of questions) {
      console.log("You:", question);
      const response = await app.inject({
        method: "POST",
        url: base + "/" + sessionId + "/turns",
        headers,
        payload: { text: question },
      });
      if (response.statusCode !== 200) throw Error(response.body);
      const answer = response.json().text;
      console.log("Agent:", answer);
      turns.push({ question, answer });
    }
    return { model, greeting, turns };
  } finally {
    await app.close();
  }
}

if (import.meta.main) {
  const questions = process.argv.slice(2);
  if (!questions.length) questions.push("What project are you proud of?");
  await converse(questions, settings(process.env));
}
