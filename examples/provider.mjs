// A provider can implement any model API or local model runtime. Return the
// model's text; CraftMind validates the JSON before executing a skill.
export default async function generate({ prompt, model, signal }) {
  const endpoint = process.env.CRAFTMIND_AI_ENDPOINT;
  if (!endpoint)
    throw Error("Set CRAFTMIND_AI_ENDPOINT to your provider endpoint");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(process.env.CRAFTMIND_API_KEY
        ? { authorization: `Bearer ${process.env.CRAFTMIND_API_KEY}` }
        : {}),
    },
    signal,
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!response.ok)
    throw Error(`Model endpoint returned HTTP ${response.status}`);
  const result = await response.json();
  return { message: result.choices[0].message.content };
}
