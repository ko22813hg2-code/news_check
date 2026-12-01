"use client";

import { useState } from "react";

type EvalResult = {
  title: string;
  url: string;
  claims: string[];
  evidences: string[];
  logicScore: number;
  evidenceScore: number;
  factRatio: number;
  logicReason: string;
  evidenceReason: string;
  missingPerspective: string;
  shareSummary: string;
  isCached?: boolean;
};

export default function Home() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<EvalResult | null>(null);
  const [error, setError] = useState("");

  const handleEvaluate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;

    setLoading(true);
    setError("");
    setResult(null);

    try {
      const res = await fetch("/api/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "解析に失敗しました。");
      }
      setResult(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "エラーが発生しました。");
    } finally {
      setLoading(false);
    }
  };

  const getShareUrl = () => {
    if (!result) return "";
    const text = [
      `【ニュース成分表示】`,
      `論理性: ${result.logicScore}点 / 根拠の信用度: ${result.evidenceScore}点（事実割合 ${result.factRatio}%）`,
      ``,
      `「${result.shareSummary}」`,
      ``,
      `記事: ${result.url}`,
      `#ニュース成分表示 #AI分析`,
    ].join("\n");
    return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}`;
  };

  const scoreColor = (score: number) => {
    if (score >= 75) return "text-emerald-600";
    if (score >= 50) return "text-amber-600";
    return "text-rose-600";
  };

  return (
    <main className="max-w-2xl mx-auto px-4 py-10 space-y-8">
      <header className="text-center space-y-2">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
          Yahoo!ニュース 成分表示チェッカー
        </h1>
        <p className="text-sm text-slate-600">
          記事の「主張」と「根拠」を分離し、論理性・信用度・欠落している視点をAIが可視化します。
        </p>
      </header>

      <form onSubmit={handleEvaluate} className="flex flex-col sm:flex-row gap-2">
        <input
          type="url"
          required
          placeholder="https://news.yahoo.co.jp/articles/..."
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="flex-1 px-4 py-3 border border-slate-300 rounded-lg shadow-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          type="submit"
          disabled={loading || !url.trim()}
          className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-3 rounded-lg font-bold transition disabled:bg-slate-400"
        >
          {loading ? "分析中..." : "成分を分析"}
        </button>
      </form>

      {error && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-sm">
          {error}
        </div>
      )}

      {result && (
        <section className="bg-white border border-slate-200 rounded-2xl shadow-md p-6 space-y-6">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                分析結果レポート
              </span>
              {result.isCached && (
                <span className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">
                  キャッシュ表示
                </span>
              )}
            </div>
            <h2 className="text-xl font-bold text-slate-900">{result.title}</h2>
          </div>

          {/* スコアカード */}
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-slate-50 border border-slate-100 p-4 rounded-xl text-center">
              <p className="text-xs font-bold text-slate-500">論理性スコア</p>
              <p className={`text-4xl font-extrabold mt-1 ${scoreColor(result.logicScore)}`}>
                {result.logicScore}
                <span className="text-sm font-normal text-slate-400"> /100</span>
              </p>
            </div>
            <div className="bg-slate-50 border border-slate-100 p-4 rounded-xl text-center">
              <p className="text-xs font-bold text-slate-500">根拠の信用度</p>
              <p className={`text-4xl font-extrabold mt-1 ${scoreColor(result.evidenceScore)}`}>
                {result.evidenceScore}
                <span className="text-sm font-normal text-slate-400"> /100</span>
              </p>
            </div>
          </div>

          {/* 事実 vs 意見の割合バー */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-semibold text-slate-600">
              <span>客観的事実 {result.factRatio}%</span>
              <span>意見・推測 {100 - result.factRatio}%</span>
            </div>
            <div className="w-full h-3 bg-amber-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all"
                style={{ width: `${result.factRatio}%` }}
              />
            </div>
          </div>

          {/* 解説 */}
          <div className="space-y-3 text-sm text-slate-700 border-t border-slate-100 pt-4">
            <p>
              <strong className="text-slate-900">論理性の理由：</strong>
              {result.logicReason}
            </p>
            <p>
              <strong className="text-slate-900">根拠の評価：</strong>
              {result.evidenceReason}
            </p>
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
              <p className="text-xs font-bold text-amber-900 mb-1">欠落している視点・反論</p>
              <p className="text-amber-950">{result.missingPerspective}</p>
            </div>
          </div>

          {/* 抽出された主張と根拠 */}
          {(result.claims.length > 0 || result.evidences.length > 0) && (
            <div className="grid sm:grid-cols-2 gap-4 border-t border-slate-100 pt-4 text-xs">
              <div>
                <h3 className="font-bold text-slate-800 mb-2">抽出された主な主張</h3>
                <ul className="list-disc pl-4 space-y-1 text-slate-600">
                  {result.claims.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="font-bold text-slate-800 mb-2">記事内の根拠・出典</h3>
                <ul className="list-disc pl-4 space-y-1 text-slate-600">
                  {result.evidences.map((ev, i) => (
                    <li key={i}>{ev}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* Xシェアボタン */}
          <div className="pt-2">
            <a
              href={getShareUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full text-center bg-slate-950 hover:bg-slate-800 text-white py-3.5 rounded-xl font-bold transition"
            >
              X (旧Twitter) で成分表示をシェア
            </a>
          </div>
        </section>
      )}
    </main>
  );
}
