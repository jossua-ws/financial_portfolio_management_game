/**
 * The base address of an OpenAI-compatible service, as the player types it in the settings
 * (https://api.openai.com/v1, https://api.mistral.ai/v1, http://localhost:11434/v1...).
 *
 * The player's API key is sent to that address, so the address is held to a few rules:
 * - it is a URL, over https: the key never travels in clear text over a network;
 * - http is accepted for this machine only (a model running locally), where nothing leaves it;
 * - it carries no credentials, no query and no fragment: the key is entered apart, and nothing but
 *   the path of the API is appended to it.
 *
 * The address is stored normalised, so that two spellings of the same address are one address.
 */

export type ParsedBaseUrl = { ok: true; baseUrl: string } | { ok: false; message: string };

/** `127.0.0.0/8` as the URL parser writes it: it turns every spelling of an IPv4 address into four decimal numbers. */
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/;

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || LOOPBACK_IPV4.test(hostname);
}

function refused(message: string): ParsedBaseUrl {
  return { ok: false, message };
}

/**
 * Checks an address and returns it normalised (lower-case host, no default port, no trailing slash),
 * or the French sentence that says why it is refused. The sentence never quotes the address.
 */
export function parseBaseUrl(input: string): ParsedBaseUrl {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refused("Cette adresse n'est pas valide. Elle doit ressembler à https://api.openai.com/v1.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return refused("Cette adresse doit commencer par https://.");
  }
  if (url.hostname === "") {
    return refused("Cette adresse n'est pas valide. Elle doit ressembler à https://api.openai.com/v1.");
  }
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    return refused(
      "Cette adresse doit commencer par https://. Le http:// n'est accepté que pour un service qui tourne sur cet ordinateur (localhost).",
    );
  }
  if (url.username !== "" || url.password !== "") {
    return refused("L'adresse ne doit contenir ni identifiant ni mot de passe : la clé se saisit à part.");
  }
  // `search` and `hash` are empty for a lone "?" or "#": the text itself is checked as well.
  if (url.search !== "" || url.hash !== "" || /[?#]/.test(text)) {
    return refused("L'adresse ne doit contenir ni « ? » ni « # » : indique seulement l'adresse de base du service.");
  }
  return { ok: true, baseUrl: url.origin + url.pathname.replace(/\/+$/, "") };
}
