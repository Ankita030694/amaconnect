"use client";

import React, { useState, useEffect, useRef, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import dynamic from "next/dynamic";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faPlus,
  faEdit,
  faTrash,
  faUpload,
  faSearch,
  faChevronLeft,
  faChevronRight,
  faTimes,
  faArrowLeft,
  faClipboardList,
  faFileAlt,
  faLink,
} from "@fortawesome/free-solid-svg-icons";
import { uploadAdminImage } from "@/lib/clientImageUpload";

const TiptapEditor = dynamic(() => import("../interviews/TiptapEditor"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center p-8 bg-slate-50 border border-slate-200 rounded-xl min-h-[380px]">
      <div className="flex flex-col items-center gap-2">
        <span className="animate-spin text-[#B8860B]">💫</span>
        <p className="text-slate-500 text-sm font-semibold">Loading Article Editor...</p>
      </div>
    </div>
  ),
});

interface ManualArticle {
  _id?: string;
  title: string;
  description: string;
  urlToImage: string;
  publishedAt: string;
  source: string;
  author: string;
  personName?: string;
  captionType?: "ARTICLE" | "VIEW POINT";
  categories: string[];
  slug?: string;
  content?: string;
  isPinned?: boolean;
  order?: number;
  isCollaboration?: boolean;
  collaboratorName?: string;
  collaboratorLogo?: string;
}

interface ReferenceLink {
  label: string;
  url: string;
}

const AVAILABLE_CATEGORIES = [
  "All",
  "Legal Updates",
  "Supreme Court",
  "High Court",
  "Legislation",
  "Corporate",
  "Criminal",
];

const DEFAULT_ARTICLE: ManualArticle = {
  title: "",
  description: "",
  urlToImage: "",
  publishedAt: new Date().toISOString(),
  source: "AMA Connect",
  author: "Vanshika Dhiman",
  personName: "",
  captionType: "ARTICLE",
  categories: ["All", "Legal Updates"],
  slug: "",
  content: "",
  isPinned: false,
  order: 1,
  isCollaboration: false,
  collaboratorName: "",
  collaboratorLogo: "",
};

const generateSlug = (title: string) =>
  title
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/--+/g, "-")
    .replace(/^-+|-+$/g, "")
    .trim();

const escapeHtml = (str: string) =>
  (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const countPlainWords = (html: string) =>
  (html || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean).length;

export default function ManualArticlesDashboard() {
  const [articles, setArticles] = useState<ManualArticle[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [formMode, setFormMode] = useState<"add" | "edit">("add");
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [article, setArticle] = useState<ManualArticle>({ ...DEFAULT_ARTICLE });

  // AI Image Studio state (image generation ONLY — zero AI text generation)
  const [aiImageStyle, setAiImageStyle] = useState<"poster" | "standalone">("poster");
  const [customVisualPrompt, setCustomVisualPrompt] = useState("");
  const [posterCaption, setPosterCaption] = useState<"VIEW POINT" | "ARTICLE">("ARTICLE");
  const [personNames, setPersonNames] = useState<string[]>([""]);
  const [baseImage, setBaseImage] = useState("");
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);

  const personCount = Math.max(1, personNames.length);

  // Manual Reference Links (appended cleanly on save if not already in body)
  const [referenceLinks, setReferenceLinks] = useState<ReferenceLink[]>([]);

  // Upload states
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingBaseImage, setUploadingBaseImage] = useState(false);
  const [uploadingCollabLogo, setUploadingCollabLogo] = useState(false);

  const coverFileInputRef = useRef<HTMLInputElement>(null);
  const baseImageInputRef = useRef<HTMLInputElement>(null);
  const collabLogoInputRef = useRef<HTMLInputElement>(null);

  // Listing / Search / Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;
  const [searchTerm, setSearchTerm] = useState("");
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchArticles = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/articles");
      if (!res.ok) throw new Error("Failed to fetch articles");
      const data: ManualArticle[] = await res.json();
      setArticles(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("Error fetching manual articles:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchArticles();
  }, []);

  // LocalStorage autosave for manual drafts
  useEffect(() => {
    if (!showForm) return;
    if (!article.title.trim() && !article.description.trim() && !article.content?.trim()) return;

    const timer = setTimeout(() => {
      const key =
        formMode === "edit" && article._id
          ? `autosave_manual_article_${article._id}`
          : "autosave_manual_article_new";
      localStorage.setItem(
        key,
        JSON.stringify({
          article,
          referenceLinks,
          baseImage,
          customVisualPrompt,
          posterCaption,
          personNames,
        })
      );
    }, 1000);

    return () => clearTimeout(timer);
  }, [
    article,
    referenceLinks,
    baseImage,
    customVisualPrompt,
    posterCaption,
    personNames,
    showForm,
    formMode,
  ]);

  const filteredArticles = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return articles;
    return articles.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.slug || "").toLowerCase().includes(q) ||
        (item.author || "").toLowerCase().includes(q) ||
        (item.source || "").toLowerCase().includes(q)
    );
  }, [articles, searchTerm]);

  const totalPages = Math.ceil(filteredArticles.length / itemsPerPage);
  const currentArticles = filteredArticles.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm]);

  const wordCount = useMemo(() => countPlainWords(article.content || ""), [article.content]);
  const readTimeMinutes = Math.max(1, Math.ceil(wordCount / 200));

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const target = e.target;
    const name = target.name;
    const value = target.type === "checkbox" ? (target as HTMLInputElement).checked : target.value;

    setArticle((prev) => {
      if (
        name === "title" &&
        (!prev.slug || prev.slug === generateSlug(prev.title))
      ) {
        return { ...prev, title: value as string, slug: generateSlug(value as string) };
      }
      return { ...prev, [name]: value };
    });
  };

  const handleCategoryToggle = (category: string) => {
    setArticle((prev) => {
      const cats = [...(prev.categories || ["All"])];
      if (cats.includes(category)) {
        const next = cats.filter((c) => c !== category);
        return { ...prev, categories: next.length > 0 ? next : ["All"] };
      }
      return { ...prev, categories: [...cats, category] };
    });
  };

  const handleUploadField = async (
    e: React.ChangeEvent<HTMLInputElement>,
    setBusy: React.Dispatch<React.SetStateAction<boolean>>,
    onSuccess: (url: string) => void,
    convertForOg = false
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setBusy(true);
      const url = await uploadAdminImage(file, { convertForOg });
      onSuccess(url);
    } catch (err: any) {
      alert(`Failed to upload image: ${err?.message || "Unknown error"}`);
    } finally {
      setBusy(false);
      e.target.value = "";
    }
  };

  const handleGenerateAIImage = async () => {
    const activeNames = personNames.map((n) => n.trim());

    if (
      aiImageStyle === "poster" &&
      !baseImage.trim() &&
      !article.title.trim() &&
      !customVisualPrompt.trim() &&
      activeNames.every((n) => !n)
    ) {
      alert("Please upload a photo or enter person name(s) before generating the article image.");
      return;
    }

    if (aiImageStyle === "standalone" && !customVisualPrompt.trim() && !article.title.trim()) {
      alert("Please enter a Visual Prompt or article Headline to generate an AI image.");
      return;
    }

    const hasCollab = Boolean(
      (article.collaboratorName || "").trim() || (article.collaboratorLogo || "").trim()
    );

    const primaryCategory =
      article.categories?.find((c) => c && c !== "All") || "Legal Updates";

    try {
      setIsGeneratingImage(true);
      const articlePlainSnippet = (article.content || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 260);

      const res = await fetch("/api/custom-news/generate-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageMode: aiImageStyle,
          layoutVariant: "article_spotlight",
          title: article.title.trim(),
          description: article.description.trim(),
          articleText: articlePlainSnippet,
          category: primaryCategory,
          customVisualPrompt: customVisualPrompt.trim(),
          badgeLabel: posterCaption,
          personCount,
          personNames: activeNames,
          authorName: activeNames[0] || article.author.trim(),
          skipAiBadge: true,
          baseImage: baseImage.trim(),
          isCollaboration: hasCollab,
          collaboratorName: (article.collaboratorName || "").trim(),
          collaboratorLogo: (article.collaboratorLogo || "").trim(),
          sourceUrl: referenceLinks[0]?.url?.trim() || "",
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.imageUrl) {
        throw new Error(data.error || `Image generation failed (HTTP ${res.status}).`);
      }

      setArticle((prev) => ({ ...prev, urlToImage: data.imageUrl }));
      if (data.warning) {
        alert(`Article image generated: ${data.warning}`);
      } else {
        alert(
          aiImageStyle === "standalone"
            ? "Standalone AI article image generated and attached!"
            : "AMA Connect Article visual generated and attached!"
        );
      }
    } catch (err: any) {
      console.error("Error generating AI image:", err);
      alert(`Failed to generate AI image: ${err?.message || "Unknown error"}`);
    } finally {
      setIsGeneratingImage(false);
    }
  };

  const addReferenceLink = () => {
    setReferenceLinks((prev) => [...prev, { label: "", url: "" }]);
  };

  const updateReferenceLink = (index: number, field: keyof ReferenceLink, value: string) => {
    setReferenceLinks((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item))
    );
  };

  const removeReferenceLink = (index: number) => {
    setReferenceLinks((prev) => prev.filter((_, idx) => idx !== index));
  };

  const buildFinalContentHtml = (): string => {
    const rawContent = (article.content || "").trim();
    const validRefs = referenceLinks.filter((r) => /^https?:\/\//i.test(r.url.trim()));
    if (validRefs.length === 0) return rawContent;

    const alreadyHasFooter = /Reference\s*\/\s*Source\s*:/i.test(rawContent);
    if (alreadyHasFooter) return rawContent;

    const anchors = validRefs
      .map((ref) => {
        const cleanUrl = ref.url.trim();
        let label = ref.label.trim();
        if (!label) {
          try {
            label = new URL(cleanUrl).hostname.replace(/^www\./i, "");
          } catch {
            label = "Source";
          }
        }
        return `<a href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(label)}</a>`;
      })
      .join(", ");

    return `${rawContent}<p><strong>Reference / Source:</strong> ${anchors}</p>`;
  };

  const handleOpenNew = () => {
    setFormMode("add");
    setArticle({ ...DEFAULT_ARTICLE, publishedAt: new Date().toISOString() });
    setReferenceLinks([]);
    setBaseImage("");
    setCustomVisualPrompt("");
    setPosterCaption("ARTICLE");
    setPersonNames([""]);
    setAiImageStyle("poster");
    setEditorSessionKey((k) => k + 1);
    setShowForm(true);
  };

  const handleEditArticle = (item: ManualArticle) => {
    setFormMode("edit");
    const normalizedCats = Array.from(
      new Set(
        (item.categories && item.categories.length > 0 ? item.categories : ["All"]).map((c) =>
          c.trim().toLowerCase() === "legal update" ? "Legal Updates" : c.trim()
        )
      )
    );
    setArticle({
      ...item,
      categories: normalizedCats,
      slug: item.slug || generateSlug(item.title),
      isPinned: Boolean(item.isPinned),
      order: typeof item.order === "number" && item.order > 0 ? item.order : 1,
      isCollaboration: Boolean(
        item.isCollaboration || item.collaboratorName || item.collaboratorLogo
      ),
      collaboratorName: item.collaboratorName || "",
      collaboratorLogo: item.collaboratorLogo || "",
    });
    setReferenceLinks([]);
    setBaseImage("");
    setCustomVisualPrompt("");
    setPosterCaption(item.captionType === "VIEW POINT" ? "VIEW POINT" : "ARTICLE");
    const splitNames = (item.personName || item.author || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setPersonNames(splitNames.length > 0 ? splitNames : [""]);
    setEditorSessionKey((k) => k + 1);
    setShowForm(true);
  };

  const handleDeleteArticle = async (id: string) => {
    if (!window.confirm("Are you sure you want to delete this article?")) return;
    try {
      const res = await fetch(`/api/articles/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
      alert("Article deleted successfully!");
      fetchArticles();
    } catch (err) {
      console.error("Error deleting article:", err);
      alert("Failed to delete article.");
    }
  };

  const handleRestoreDraft = () => {
    const key =
      formMode === "edit" && article._id
        ? `autosave_manual_article_${article._id}`
        : "autosave_manual_article_new";
    const saved = localStorage.getItem(key);
    if (!saved) {
      alert("No autosaved draft found in browser storage.");
      return;
    }
    try {
      const parsed = JSON.parse(saved);
      if (parsed.article) setArticle(parsed.article);
      if (Array.isArray(parsed.referenceLinks)) setReferenceLinks(parsed.referenceLinks);
      if (typeof parsed.baseImage === "string") setBaseImage(parsed.baseImage);
      if (typeof parsed.customVisualPrompt === "string")
        setCustomVisualPrompt(parsed.customVisualPrompt);
      if (parsed.posterCaption === "VIEW POINT" || parsed.posterCaption === "ARTICLE")
        setPosterCaption(parsed.posterCaption);
      if (Array.isArray(parsed.personNames) && parsed.personNames.length > 0) {
        setPersonNames(parsed.personNames.map((n: unknown) => String(n || "")));
      }
      setEditorSessionKey((k) => k + 1);
      alert("Draft restored!");
    } catch {
      alert("Could not parse saved draft.");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const finalContent = buildFinalContentHtml();
    if (!article.title.trim() || !article.description.trim() || !article.urlToImage.trim()) {
      alert("Headline, Summary Description, and Featured Image are required.");
      return;
    }
    if (!finalContent.replace(/<[^>]*>/g, "").trim()) {
      alert("Please write the article content body before publishing.");
      return;
    }

    const normalizedCategories = Array.from(
      new Set([
        "All",
        ...(article.categories || []).map((c) =>
          c.trim().toLowerCase() === "legal update" ? "Legal Updates" : c.trim()
        ),
      ])
    ).filter(Boolean);

    const activeNames = personNames
      .map((n) => n.trim())
      .filter(Boolean);
    const hasCollab = Boolean(
      (article.collaboratorName || "").trim() || (article.collaboratorLogo || "").trim()
    );

    const payload: ManualArticle = {
      ...article,
      title: article.title.trim(),
      description: article.description.trim(),
      slug: article.slug?.trim() || generateSlug(article.title),
      content: finalContent,
      urlToImage: article.urlToImage.trim(),
      personName: activeNames.join(", "),
      captionType: posterCaption,
      categories: normalizedCategories,
      isPinned: Boolean(article.isPinned),
      order: Number(article.order) || 1,
      isCollaboration: hasCollab,
      collaboratorName: hasCollab ? (article.collaboratorName || "").trim() : "",
      collaboratorLogo: hasCollab ? (article.collaboratorLogo || "").trim() : "",
    };

    try {
      setIsSubmitting(true);
      const endpoint =
        formMode === "add" ? "/api/articles" : `/api/articles/${article._id}`;
      const method = formMode === "add" ? "POST" : "PUT";

      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Failed to save article");
      }

      const saveKey =
        formMode === "edit" && article._id
          ? `autosave_manual_article_${article._id}`
          : "autosave_manual_article_new";
      localStorage.removeItem(saveKey);

      alert(
        formMode === "add"
          ? "Manual article published!"
          : "Manual article updated!"
      );
      setShowForm(false);
      fetchArticles();
    } catch (err: any) {
      alert(`Error saving article: ${err?.message || "Unknown error"}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto bg-slate-50 min-h-dvh text-slate-800 font-sans">
      <AnimatePresence>
        {!showForm ? (
          <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            className="space-y-6"
          >
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-slate-200 pb-5 bg-white p-6 rounded-2xl shadow-3xs">
              <div>
                <h1 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                  <span className="text-[#B8860B]">✍️</span>
                  <span>Manual Articles</span>
                </h1>
                <p className="text-slate-500 text-xs mt-1 font-semibold">
                  Write and publish 100% human-authored articles &amp; viewpoints (separate from News) with AI-powered visuals.
                </p>
              </div>
              <button
                onClick={handleOpenNew}
                className="bg-[#B8860B] hover:bg-[#9E7307] text-white px-5 py-3 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all cursor-pointer shadow-3xs"
              >
                <FontAwesomeIcon icon={faPlus} />
                <span>Write New Article</span>
              </button>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-3xs">
                <span className="text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                  Published Articles
                </span>
                <p className="text-3xl font-black text-[#B8860B] mt-1">{articles.length}</p>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-3xs">
                <span className="text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                  Pinned Lead Articles
                </span>
                <p className="text-3xl font-black text-emerald-700 mt-1">
                  {articles.filter((a) => a.isPinned).length}
                </p>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-3xs">
                <span className="text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                  View Points
                </span>
                <p className="text-3xl font-black text-slate-800 mt-1">
                  {articles.filter((a) => a.captionType === "VIEW POINT").length}
                </p>
              </div>
            </div>

            {/* Search */}
            <div className="flex bg-white p-4 rounded-2xl border border-slate-100 shadow-3xs items-center gap-3">
              <FontAwesomeIcon icon={faSearch} className="text-slate-400 text-sm ml-2" />
              <input
                type="text"
                placeholder="Search articles by title, slug, author, or source..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-transparent border-none text-xs sm:text-sm focus:outline-none placeholder-slate-400 text-slate-700"
              />
            </div>

            {/* Table */}
            {loading ? (
              <div className="flex justify-center items-center py-20 bg-white rounded-2xl border border-slate-100 shadow-3xs">
                <div className="flex flex-col items-center gap-2">
                  <span className="animate-spin text-2xl text-[#B8860B]">💫</span>
                  <p className="text-slate-500 text-sm font-semibold">Loading news articles...</p>
                </div>
              </div>
            ) : currentArticles.length === 0 ? (
              <div className="text-center py-20 bg-white rounded-2xl border border-slate-100 shadow-3xs border-dashed border-slate-200">
                <FontAwesomeIcon icon={faClipboardList} className="text-slate-300 text-4xl mb-4" />
                <p className="text-slate-400 text-sm italic">No manual news articles found.</p>
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-slate-100 shadow-3xs overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-100">
                        <th className="p-4 text-xs font-bold text-slate-400 uppercase">Cover</th>
                        <th className="p-4 text-xs font-bold text-slate-400 uppercase">Article</th>
                        <th className="p-4 text-xs font-bold text-slate-400 uppercase">Categories</th>
                        <th className="p-4 text-xs font-bold text-slate-400 uppercase text-right">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {currentArticles.map((item) => (
                        <tr key={item._id} className="hover:bg-slate-50/50 transition-colors">
                          <td className="p-4">
                            <img
                              src={item.urlToImage || "/logo_qa.png"}
                              alt={item.title}
                              className="w-24 aspect-[16/9] object-contain rounded-lg bg-[#FAF8F3] border border-slate-200/70 shadow-3xs"
                            />
                          </td>
                          <td className="p-4 max-w-md">
                            <span className="font-extrabold text-slate-900 text-xs sm:text-sm line-clamp-1">
                              {item.title}
                            </span>
                            <div className="flex gap-2 items-center text-[10px] text-slate-400 font-semibold mt-1 flex-wrap">
                              <span>{new Date(item.publishedAt).toLocaleDateString()}</span>
                              <span>•</span>
                              <span>By: {item.author}</span>
                              <span>•</span>
                              <span className="font-mono text-slate-500">/articles/{item.slug}</span>
                              {item.isPinned && (
                                <>
                                  <span>•</span>
                                  <span className="text-[#B8860B] font-bold">
                                    📌 Pinned (Order: {item.order || 1})
                                  </span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="p-4">
                            <div className="flex gap-1 flex-wrap">
                              {item.categories?.map((cat) => (
                                <span
                                  key={cat}
                                  className="text-[10px] font-medium bg-slate-100 border border-slate-200 text-slate-600 px-1.5 py-0.5 rounded-sm"
                                >
                                  {cat}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="p-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {item.slug && (
                                <a
                                  href={`/articles/${item.slug}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 h-8 rounded-lg hover:bg-amber-50 border border-slate-150 flex items-center justify-center text-slate-500 hover:text-[#B8860B] text-[10px] font-bold transition-colors"
                                  title="View Live Article"
                                >
                                  View ↗
                                </a>
                              )}
                              <button
                                onClick={() => handleEditArticle(item)}
                                className="w-8 h-8 rounded-lg hover:bg-slate-100 border border-slate-150 flex items-center justify-center text-slate-500 hover:text-[#B8860B] transition-colors cursor-pointer"
                                title="Edit article"
                              >
                                <FontAwesomeIcon icon={faEdit} className="text-xs" />
                              </button>
                              <button
                                onClick={() => handleDeleteArticle(item._id!)}
                                className="w-8 h-8 rounded-lg hover:bg-red-50 border border-slate-150 flex items-center justify-center text-slate-500 hover:text-red-600 transition-colors cursor-pointer"
                                title="Delete article"
                              >
                                <FontAwesomeIcon icon={faTrash} className="text-xs" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-between p-4 border-t border-slate-100 bg-slate-50/50">
                    <span className="text-xs text-slate-400 font-semibold">
                      Page {currentPage} of {totalPages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                        disabled={currentPage === 1}
                        className="p-2 border border-slate-200 rounded-lg hover:bg-white text-slate-500 disabled:opacity-40 cursor-pointer"
                      >
                        <FontAwesomeIcon icon={faChevronLeft} className="text-xs" />
                      </button>
                      <button
                        onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                        disabled={currentPage === totalPages}
                        className="p-2 border border-slate-200 rounded-lg hover:bg-white text-slate-500 disabled:opacity-40 cursor-pointer"
                      >
                        <FontAwesomeIcon icon={faChevronRight} className="text-xs" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        ) : (
          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            className="bg-white rounded-2xl shadow-3xs border border-slate-100 overflow-hidden"
          >
            {/* Form Header */}
            <div className="p-4 sm:p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 sticky top-0 bg-white z-10">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="w-9 h-9 rounded-full bg-slate-50 border border-slate-200 flex items-center justify-center hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer"
                >
                  <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                </button>
                <div>
                  <h2 className="text-lg font-black text-slate-900">
                    {formMode === "add"
                      ? "Write Manual Article"
                      : "Edit Manual Article"}
                  </h2>
                  <p className="text-[11px] text-slate-500 font-medium">
                    100% manual text authoring • AI image studio enabled for featured &amp; inline visuals
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-600">
                  {wordCount} words • {readTimeMinutes} min read
                </span>
                <button
                  type="button"
                  onClick={handleRestoreDraft}
                  className="bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <FontAwesomeIcon icon={faClipboardList} className="text-xs" />
                  <span>Restore Draft</span>
                </button>
              </div>
            </div>

            <form
              onSubmit={handleSubmit}
              className="p-4 sm:p-6 space-y-6 max-h-[calc(100dvh-180px)] overflow-y-auto"
            >
              {/* Manual Headline, Slug & Summary + AI Image Studio */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5">
                      Headline (Title) <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      name="title"
                      value={article.title}
                      onChange={handleInputChange}
                      required
                      placeholder="Write your news article headline manually..."
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-[#B8860B] focus:bg-white transition-all text-slate-800 font-semibold placeholder:font-normal placeholder:text-slate-400"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
                        Article URL Slug <span className="text-red-500">*</span>
                      </label>
                      <span className="text-[10px] font-mono text-slate-400">
                        /articles/{article.slug || "your-article-slug"}
                      </span>
                    </div>
                    <input
                      type="text"
                      name="slug"
                      value={article.slug || ""}
                      onChange={handleInputChange}
                      required
                      placeholder="e.g. supreme-court-ruling-2026"
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm font-mono focus:outline-none focus:border-[#B8860B] focus:bg-white transition-all text-slate-800 placeholder:text-slate-400"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
                        Summary / Preview Description <span className="text-red-500">*</span>
                      </label>
                      <span
                        className={`text-[10px] font-bold ${
                          article.description.length >= 120 && article.description.length <= 230
                            ? "text-emerald-600"
                            : "text-slate-400"
                        }`}
                      >
                        {article.description.length} chars (ideal 120–230)
                      </span>
                    </div>
                    <textarea
                      name="description"
                      value={article.description}
                      onChange={handleInputChange}
                      required
                      rows={4}
                      placeholder="Write a concise 1–2 sentence summary for the news feed card and SEO description..."
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-[#B8860B] focus:bg-white transition-all text-slate-800 placeholder:text-slate-400 resize-y"
                    />
                  </div>
                </div>

                {/* AI Image Studio Card */}
                <div className="p-4 rounded-2xl border border-amber-200/80 bg-[#FDFBF6] space-y-4">
                  <div className="flex items-center justify-between gap-2 border-b border-amber-200/60 pb-3">
                    <div>
                      <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                        <span>✨</span>
                        <span>AI News Image Studio</span>
                      </h3>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Generate the featured image with AI (or upload manually) for your article.
                      </p>
                    </div>
                  </div>

                  {/* AI Image Style Switcher */}
                  <div className="flex bg-white border border-amber-200/70 p-1 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setAiImageStyle("poster")}
                      className={`flex-1 py-2 px-3 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                        aiImageStyle === "poster"
                          ? "bg-[#30261C] text-[#FAF6EE] shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Branded 16:9 News Poster
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiImageStyle("standalone")}
                      className={`flex-1 py-2 px-3 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                        aiImageStyle === "standalone"
                          ? "bg-[#30261C] text-[#FAF6EE] shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Standalone AI Artwork
                    </button>
                  </div>

                  {/* Custom AI Visual Prompt */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wide mb-1">
                      AI Image Visual Prompt{" "}
                      <span className="text-slate-400 font-normal normal-case">
                        (Optional — defaults to your Headline)
                      </span>
                    </label>
                    <textarea
                      value={customVisualPrompt}
                      onChange={(e) => setCustomVisualPrompt(e.target.value)}
                      rows={2}
                      placeholder="e.g. Scales of justice with digital gavel and court building in warm gold and mocha tones..."
                      className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs focus:outline-none focus:border-[#B8860B] text-slate-800 placeholder:text-slate-400 resize-none"
                    />
                  </div>

                  {aiImageStyle === "poster" && (
                    <div className="space-y-3 pt-1">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wide mb-1">
                            Caption Badge
                          </label>
                          <select
                            value={posterCaption}
                            onChange={(e) =>
                              setPosterCaption(
                                e.target.value === "VIEW POINT" ? "VIEW POINT" : "ARTICLE"
                              )
                            }
                            className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none focus:border-[#B8860B] text-slate-800 cursor-pointer"
                          >
                            <option value="VIEW POINT">View Point</option>
                            <option value="ARTICLE">Article</option>
                          </select>
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wide">
                              Single Photo Upload
                            </label>
                            <input
                              type="file"
                              ref={baseImageInputRef}
                              accept="image/*"
                              onChange={(e) =>
                                handleUploadField(
                                  e,
                                  setUploadingBaseImage,
                                  setBaseImage,
                                  true
                                )
                              }
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => baseImageInputRef.current?.click()}
                              disabled={uploadingBaseImage}
                              className="text-[10px] font-bold text-[#B8860B] hover:underline cursor-pointer disabled:opacity-50"
                            >
                              {uploadingBaseImage ? "Uploading..." : "+ Upload Photo"}
                            </button>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={baseImage}
                              onChange={(e) => setBaseImage(e.target.value)}
                              placeholder="Single photo (1, 2, 3+ people)"
                              className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#B8860B] text-slate-800 placeholder:text-slate-400"
                            />
                            {baseImage && (
                              <button
                                type="button"
                                onClick={() => setBaseImage("")}
                                className="p-2 text-slate-400 hover:text-red-500 cursor-pointer"
                                title="Clear uploaded photo"
                              >
                                <FontAwesomeIcon icon={faTimes} className="text-xs" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Dynamic Left-to-Right Person Names with + Add Person */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wide">
                            Person Names ({personCount} {personCount === 1 ? "Person" : "Persons"} — Shown Below Photo)
                          </label>
                          <button
                            type="button"
                            onClick={() => setPersonNames((prev) => [...prev, ""])}
                            className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 border border-[#D4AF37]/40 text-[#B8860B] text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <FontAwesomeIcon icon={faPlus} />
                            <span>Add Person</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {personNames.map((pName, idx) => (
                            <div key={idx} className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={pName}
                                onChange={(e) => {
                                  const next = [...personNames];
                                  next[idx] = e.target.value;
                                  setPersonNames(next);
                                }}
                                placeholder={`Person ${idx + 1} Name${personCount > 1 ? " (L → R)" : ""}`}
                                className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#B8860B] text-slate-800 placeholder:text-slate-400"
                              />
                              {personNames.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPersonNames((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="p-2 text-slate-400 hover:text-red-500 cursor-pointer"
                                  title="Remove person"
                                >
                                  <FontAwesomeIcon icon={faTimes} className="text-xs" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Collaboration Logo & Publisher Name (Big Logo on Poster) */}
                      <div className="pt-2 border-t border-amber-200/60 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[11px] font-bold text-slate-800 uppercase tracking-wide">
                            Collaboration Logo &amp; Publisher Name
                          </label>
                          <span className="text-[10px] text-slate-500">
                            {personCount === 1 ? "Shown large on right" : "Shown large top-center"}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <input
                            type="text"
                            name="collaboratorName"
                            value={article.collaboratorName || ""}
                            onChange={handleInputChange}
                            placeholder="Firm / Publisher Name (e.g. Lexlegis.ai)"
                            className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#B8860B] text-slate-800"
                          />
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              name="collaboratorLogo"
                              value={article.collaboratorLogo || ""}
                              onChange={handleInputChange}
                              placeholder="Upload or paste collaboration logo"
                              className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#B8860B] text-slate-800"
                            />
                            <input
                              type="file"
                              ref={collabLogoInputRef}
                              accept="image/*"
                              onChange={(e) =>
                                handleUploadField(
                                  e,
                                  setUploadingCollabLogo,
                                  (url) =>
                                    setArticle((prev) => ({
                                      ...prev,
                                      collaboratorLogo: url,
                                      isCollaboration: true,
                                    })),
                                  true
                                )
                              }
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => collabLogoInputRef.current?.click()}
                              disabled={uploadingCollabLogo}
                              className="px-2.5 py-2 bg-white border border-slate-200 rounded-xl text-[10px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
                            >
                              {uploadingCollabLogo ? "..." : "Upload"}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Featured Image URL + Generate / Upload Buttons */}
                  <div className="pt-2 border-t border-amber-200/60 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
                        Featured Image URL <span className="text-red-500">*</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="file"
                          ref={coverFileInputRef}
                          accept="image/*"
                          onChange={(e) =>
                            handleUploadField(
                              e,
                              setUploadingCover,
                              (url) => setArticle((prev) => ({ ...prev, urlToImage: url })),
                              false
                            )
                          }
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => coverFileInputRef.current?.click()}
                          disabled={uploadingCover}
                          className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <FontAwesomeIcon icon={faUpload} />
                          <span>{uploadingCover ? "Uploading..." : "Upload"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleGenerateAIImage}
                          disabled={isGeneratingImage}
                          className="px-3.5 py-1.5 bg-gradient-to-r from-[#B8860B] to-[#9E7307] hover:from-[#9E7307] hover:to-[#8A6506] text-white rounded-lg text-[11px] font-bold transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
                        >
                          <span>
                            {isGeneratingImage
                              ? "💫 Generating AI Image..."
                              : aiImageStyle === "standalone"
                                ? "✨ Generate AI Artwork"
                                : "✨ Generate AI Poster"}
                          </span>
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      name="urlToImage"
                      value={article.urlToImage}
                      onChange={handleInputChange}
                      required
                      placeholder="e.g. /api/images/... or https://..."
                      className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs sm:text-sm focus:outline-none focus:border-[#B8860B] text-slate-800 placeholder:text-slate-400"
                    />
                  </div>
                </div>
              </div>

              {/* Manual Rich-Text Article Body + Inline AI Image Button */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wide flex items-center gap-1.5">
                    <FontAwesomeIcon icon={faFileAlt} className="text-[#B8860B]" />
                    <span>
                      Article Content (Written Manually) <span className="text-red-500">*</span>
                    </span>
                  </label>
                  <span className="text-[11px] text-slate-500">
                    Tip: Use <strong>H2 / H3</strong> headings for Table of Contents &amp; click{" "}
                    <strong className="text-[#B8860B]">✨ AI Image</strong> in the toolbar to embed AI visuals inside the article.
                  </span>
                </div>

                <TiptapEditor
                  key={editorSessionKey}
                  content={article.content || ""}
                  onChange={(html) => setArticle((prev) => ({ ...prev, content: html }))}
                  placeholder=""
                  enableAiImage={true}
                  aiImageContextTitle={article.title}
                  aiImageContextCategory={
                    article.categories?.find((c) => c && c !== "All") || "Legal Updates"
                  }
                  className="min-h-[420px]"
                />
              </div>

              {/* Optional Manual Reference Links */}
              <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/60 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                      <FontAwesomeIcon icon={faLink} className="text-[#B8860B]" />
                      <span>Reference / Source Links (Optional)</span>
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Any links added here are appended as a clean Reference / Source line at the bottom when publishing.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addReferenceLink}
                    className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg text-xs font-bold text-[#B8860B] flex items-center gap-1 cursor-pointer"
                  >
                    <FontAwesomeIcon icon={faPlus} />
                    <span>Add Source</span>
                  </button>
                </div>

                {referenceLinks.length > 0 && (
                  <div className="space-y-2">
                    {referenceLinks.map((ref, idx) => (
                      <div key={idx} className="flex flex-col sm:flex-row gap-2 items-center">
                        <input
                          type="text"
                          value={ref.label}
                          onChange={(e) => updateReferenceLink(idx, "label", e.target.value)}
                          placeholder="Source Label (e.g. Supreme Court of India)"
                          className="w-full sm:w-1/3 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#B8860B]"
                        />
                        <input
                          type="url"
                          value={ref.url}
                          onChange={(e) => updateReferenceLink(idx, "url", e.target.value)}
                          placeholder="https://..."
                          className="w-full sm:flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#B8860B]"
                        />
                        <button
                          type="button"
                          onClick={() => removeReferenceLink(idx)}
                          className="p-2 text-slate-400 hover:text-red-500 cursor-pointer"
                          title="Remove reference"
                        >
                          <FontAwesomeIcon icon={faTimes} className="text-xs" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Publishing Metadata & Preview */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5">
                        Source
                      </label>
                      <input
                        type="text"
                        name="source"
                        value={article.source}
                        onChange={handleInputChange}
                        placeholder="e.g. AMA Connect"
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-[#B8860B] focus:bg-white text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5">
                        Author
                      </label>
                      <input
                        type="text"
                        name="author"
                        value={article.author}
                        onChange={handleInputChange}
                        placeholder="e.g. Vanshika Dhiman"
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-[#B8860B] focus:bg-white text-slate-800"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5">
                      Publication Date
                    </label>
                    <input
                      type="date"
                      value={(() => {
                        try {
                          const d = new Date(article.publishedAt);
                          return !isNaN(d.getTime())
                            ? d.toISOString().split("T")[0]
                            : new Date().toISOString().split("T")[0];
                        } catch {
                          return new Date().toISOString().split("T")[0];
                        }
                      })()}
                      onChange={(e) => {
                        if (e.target.value) {
                          setArticle((prev) => ({
                            ...prev,
                            publishedAt: new Date(`${e.target.value}T09:00:00+05:30`).toISOString(),
                          }));
                        }
                      }}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:border-[#B8860B] focus:bg-white text-slate-800"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5">
                      Categories
                    </label>
                    <div className="flex flex-wrap gap-2 mt-1">
                      {AVAILABLE_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => handleCategoryToggle(cat)}
                          className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
                            article.categories.includes(cat)
                              ? "bg-[#B8860B] border-[#B8860B] text-white"
                              : "bg-white border-slate-200 text-slate-500 hover:border-[#B8860B] hover:text-[#B8860B]"
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        id="manualIsPinned"
                        name="isPinned"
                        checked={Boolean(article.isPinned)}
                        onChange={handleInputChange}
                        className="w-4 h-4 text-[#B8860B] rounded border-slate-300 focus:ring-[#B8860B]"
                      />
                      <label
                        htmlFor="manualIsPinned"
                        className="text-sm font-bold text-slate-700 cursor-pointer"
                      >
                        Pin to Top of Articles Feed
                      </label>
                    </div>

                    {article.isPinned && (
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                          Order (1 = Lead)
                        </label>
                        <input
                          type="number"
                          name="order"
                          value={article.order || 1}
                          onChange={handleInputChange}
                          className="w-20 bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:border-[#B8860B]"
                          min={1}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Live Cover Preview */}
                <div className="p-4 border border-slate-200 rounded-2xl bg-slate-50 flex flex-col justify-between">
                  <span className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-2">
                    Featured Image Preview (Full 16:9 Uncropped)
                  </span>
                  {article.urlToImage ? (
                    <div className="w-full aspect-[16/9] rounded-xl border border-slate-200 bg-[#FAF8F3] overflow-hidden flex items-center justify-center">
                      <img
                        src={article.urlToImage}
                        alt="Featured preview"
                        className="w-full h-full object-contain"
                      />
                    </div>
                  ) : (
                    <div className="w-full aspect-[16/9] bg-slate-200/70 rounded-xl flex flex-col items-center justify-center text-slate-400 text-xs text-center p-4">
                      <span className="text-2xl mb-1">🖼️</span>
                      <span>
                        No featured image yet. Use <strong>Generate AI Poster / Artwork</strong> or{" "}
                        <strong>Upload</strong> above.
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Submit Footer */}
              <div className="flex items-center justify-end gap-3 pt-6 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-6 py-2.5 border border-slate-200 rounded-xl text-slate-600 font-bold text-sm hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="bg-[#B8860B] hover:bg-[#9E7307] text-white px-8 py-2.5 rounded-xl font-bold text-sm transition-all shadow-md shadow-amber-900/10 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isSubmitting
                    ? "Saving..."
                    : formMode === "add"
                      ? "Publish Article"
                      : "Save Article Changes"}
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
