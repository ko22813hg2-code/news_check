import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import * as cheerio from "cheerio";
import { GoogleGenAI } from "@google/genai";
import { kv } from "@vercel/kv";

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

// 混雑（503）時に自動で次の無料枠モデルへ切り替えるフォールバック順
const FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
];

const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX_PER_HOUR || 10);
const RATE_LIMIT_WINDOW_SEC = 60 * 60; // 1時間
const CACHE_TTL_SEC = 60 * 60 * 24 * 7; // 7日間

// KV未設定時（ローカル開発など）のフォールバック用インメモリ制限
const memoryRateLimit = new Map<string, { count: number; resetAt: number }>();

function hasKvConfig(): boolean {
  return Boolean(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);
}

function normalizeUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.hostname !== "news.yahoo.co.jp") {
      return null;
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return req.headers.get("x-real-ip") || "unknown";
}

async function checkRateLimit(ip: string): Promise<{ allowed: boolean; remaining: number }> {
  const key = `ratelimit:${ip}`;

  if (hasKvConfig()) {
    try {
      const current = await kv.incr(key);
      if (current === 1) {
        await kv.expire(key, RATE_LIMIT_WINDOW_SEC);
      }
      return {
        allowed: current <= RATE_LIMIT_MAX,
        remaining: Math.max(0, RATE_LIMIT_MAX - current),
      };
    } catch (e) {
      console.warn("KV rate limit error, falling back to memory:", e);
    }
  }

  const now = Date.now();
  const entry = memoryRateLimit.get(key);
  if (!entry || now > entry.resetAt) {
    memoryRateLimit.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_SEC * 1000 });
    return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
  }

  entry.count += 1;
  return {
    allowed: entry.count <= RATE_LIMIT_MAX,
    remaining: Math.max(0, RATE_LIMIT_MAX - entry.count),
  };
}

function extractYahooArticle(html: string): { title: string; body: string } {
  const $ = cheerio.load(html);

  // 不要要素の削除
  $("script, style, nav, header, footer, aside").remove();

  const title =
    $('meta[property="og:title"]').attr("content")?.replace(/ - Yahoo!ニュース$/, "").trim() ||
    $("h1").first().text().trim() ||
    "タイトル不明";

  // Yahoo!ニュースの本文抽出（クラス名変更に備えて複数セレクタ＋フォールバック）
  const selectors = [
    ".article_body p",
    "article p.yjDirectSlinkTarget",
    "article p",
    "main p",
  ];

  let body = "";
  for (const selector of selectors) {
    const paragraphs = $(selector)
      .map((_, el) => $(el).text().trim())
      .get()
      .filter((text) => text.length > 20);

    if (paragraphs.length > 0) {
      body = paragraphs.join("\n");
      break;
    }
  }

  return { title, body };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function generateWithFallback(prompt: string): Promise<string> {
  let lastError: unknown = null;

  for (const model of FALLBACK_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction:
            "あなたはメディアリテラシーと論理分析の専門家です。客観的かつ中立的なニュース分析官として、厳密なJSONのみを出力してください。",
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      });
      if (response.text) {
        return response.text;
      }
    } catch (err) {
      lastError = err;
      console.warn(`Model ${model} failed, trying next model...`, err);
      await sleep(800);
    }
  }

  throw lastError || new Error("AIモデルの応答を取得できませんでした。");
}

export async function POST(req: NextRequest) {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return NextResponse.json(
        { error: "サーバー側に GEMINI_API_KEY が設定されていません。" },
        { status: 500 }
      );
    }

    const { url } = await req.json();

    // 1. Yahoo!ニュースのURLバリデーションと正規化
    const cleanUrl = typeof url === "string" ? normalizeUrl(url) : null;
    if (!cleanUrl) {
      return NextResponse.json(
        { error: "Yahoo!ニュース（https://news.yahoo.co.jp/...）のURLを入力してください。" },
        { status: 400 }
      );
    }

    // 2. キャッシュ確認（キャッシュヒット時はレート制限・API枠を消費しない）
    if (hasKvConfig()) {
      try {
        const cached = await kv.get<Record<string, unknown>>(`eval:${cleanUrl}`);
        if (cached) {
          return NextResponse.json({ ...cached, isCached: true });
        }
      } catch (e) {
        console.warn("KV cache read error:", e);
      }
    }

    // 3. IPベースのリクエスト制限
    const ip = getClientIp(req);
    const rate = await checkRateLimit(ip);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `リクエスト上限（1時間あたり${RATE_LIMIT_MAX}回）に達しました。しばらく時間を置いてお試しください。` },
        { status: 429 }
      );
    }

    // 4. Yahoo!ニュース記事の取得・本文抽出
    const { data: html } = await axios.get(cleanUrl, {
      timeout: 10000,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
      },
    });

    const { title, body } = extractYahooArticle(html);
    if (!body || body.length < 50) {
      return NextResponse.json(
        { error: "記事本文を十分に取得できませんでした。記事ページのURL（/articles/...）を指定してください。" },
        { status: 422 }
      );
    }

    // 5. Gemini API（無料枠対応・自動フォールバック付き）による2段階構造化分析
    const prompt = `以下のニュース記事を客観的に分析し、必ず指定されたJSON形式のみで回答してください。

【分析手順】
ステップ1: 記事から「検証可能な主な主張(claims)」と「記事内で示されている客観的根拠・一次ソース(evidences)」を別々に抽出する。
ステップ2: 抽出した主張と根拠のみに基づき、以下の定量ルーブリックで採点する。
- logicScore (0-100): 基準点70点。主張と根拠の接続が妥当なら加点、論理的飛躍・過剰な断定・感情的煽り・反論や留保の欠如があれば減点。
- evidenceScore (0-100): 基準点50点。一次情報・公的データ・実名証言・具体的な出典があれば加点、伝聞（「関係者によると」等のみ）や根拠なき推測が多ければ減点。
- factRatio (0-100): 記事全体に占める「客観的事実」の割合（残りが意見・推測）。

【出力JSONスキーマ】
{
  "claims": ["主な主張1（簡潔に）", "主な主張2"],
  "evidences": ["示された根拠1（簡潔に）", "示された根拠2"],
  "logicScore": 0から100の整数,
  "evidenceScore": 0から100の整数,
  "factRatio": 0から100の整数,
  "logicReason": "論理性スコアの根拠（100文字以内）",
  "evidenceReason": "根拠の信用度スコアの根拠（100文字以内）",
  "missingPerspective": "この記事に欠落している視点や反論（80文字以内）",
  "shareSummary": "X(Twitter)で議論を生みやすい客観的な成分表示コメント（70文字以内）"
}

【記事タイトル】
${title}

【記事本文】
${body.slice(0, 3500)}
`;

    const rawContent = await generateWithFallback(prompt);
    const parsed = JSON.parse(rawContent);

    const clamp = (n: unknown, fallback = 50) => {
      const num = Number(n);
      if (Number.isNaN(num)) return fallback;
      return Math.max(0, Math.min(100, Math.round(num)));
    };

    const result = {
      title,
      url: cleanUrl,
      claims: Array.isArray(parsed.claims) ? parsed.claims.slice(0, 4) : [],
      evidences: Array.isArray(parsed.evidences) ? parsed.evidences.slice(0, 4) : [],
      logicScore: clamp(parsed.logicScore),
      evidenceScore: clamp(parsed.evidenceScore),
      factRatio: clamp(parsed.factRatio),
      logicReason: String(parsed.logicReason || ""),
      evidenceReason: String(parsed.evidenceReason || ""),
      missingPerspective: String(parsed.missingPerspective || ""),
      shareSummary: String(parsed.shareSummary || ""),
      analyzedAt: new Date().toISOString(),
    };

    // 6. キャッシュ保存（7日間）
    if (hasKvConfig()) {
      try {
        await kv.set(`eval:${cleanUrl}`, result, { ex: CACHE_TTL_SEC });
      } catch (e) {
        console.warn("KV cache write error:", e);
      }
    }

    return NextResponse.json({ ...result, isCached: false });
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : "";
    if (rawMsg.includes("503") || rawMsg.includes("UNAVAILABLE") || rawMsg.includes("high demand")) {
      return NextResponse.json(
        { error: "現在AIサーバーのアクセスが集中しています。数秒おいて再度「成分を分析」を押してください。" },
        { status: 503 }
      );
    }
    return NextResponse.json(
      { error: rawMsg || "解析中に予期しないエラーが発生しました。" },
      { status: 500 }
    );
  }
}
