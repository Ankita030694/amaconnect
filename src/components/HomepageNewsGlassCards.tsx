"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";

interface Article {
  title: string;
  description: string;
  url: string;
  urlToImage: string;
  publishedAt: string;
  source: string;
  author: string;
  slug?: string;
}

const timeAgo = (dateStr: string) => {
  const date = new Date(dateStr);
  const now = new Date();
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  let interval = seconds / 31536000;
  if (interval > 1) return Math.floor(interval) + "y ago";
  interval = seconds / 2592000;
  if (interval > 1) return Math.floor(interval) + "mo ago";
  interval = seconds / 86400;
  if (interval > 1) return Math.floor(interval) + "d ago";
  interval = seconds / 3600;
  if (interval > 1) return Math.floor(interval) + "h ago";
  interval = seconds / 60;
  if (interval > 1) return Math.floor(interval) + "m ago";
  return "just now";
};

export default function HomepageNewsGlassCards() {
  const [allArticles, setAllArticles] = useState<Article[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isFading, setIsFading] = useState(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  useEffect(() => {
    async function fetchNews() {
      try {
        setIsLoading(true);
        const res = await fetch("/api/news?page=1");
        if (res.ok) {
          const data = await res.json();
          setAllArticles(data.articles || []);
        }
      } catch (err) {
        console.error("Error loading Indian legal news:", err);
      } finally {
        setIsLoading(false);
      }
    }
    fetchNews();
  }, []);

  useEffect(() => {
    if (allArticles.length <= 3) return;

    const interval = setInterval(() => {
      setIsFading(true);
      setTimeout(() => {
        setCurrentIndex((prev) => (prev + 3) % allArticles.length);
        setIsFading(false);
      }, 400); // 400ms fade transition
    }, 6000); // Rotate every 6 seconds

    return () => clearInterval(interval);
  }, [allArticles.length]);

  const handleImageError = (url: string) => {
    setBrokenImages((prev) => ({ ...prev, [url]: true }));
  };

  if (isLoading || allArticles.length === 0) {
    return null; // Or a skeleton
  }

  // Get current 3 articles to display (wrap around if needed)
  const displayedArticles = allArticles.length > 3
    ? [
      allArticles[currentIndex % allArticles.length],
      allArticles[(currentIndex + 1) % allArticles.length],
      allArticles[(currentIndex + 2) % allArticles.length]
    ]
    : allArticles;

  return (
    <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-8 mb-4">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-xl sm:text-2xl font-extrabold text-[#2D2219]">Trending Legal News</h2>
        <Link href="/news" className="text-sm font-bold text-[#D4AF37] hover:text-[#B8860B] transition-colors">
          View All News
        </Link>
      </div>
      <div className={`grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6 transition-opacity duration-500 ${isFading ? 'opacity-0' : 'opacity-100'}`}>
        {displayedArticles.map((story, index) => {
          if (!story) return null;
          const hasImage = !!story.urlToImage && !brokenImages[story.urlToImage];

          return (
            <Link
              key={`${currentIndex}-${index}`}
              href={story.slug ? `/news/${story.slug}` : (story.url || '#')}
              target={story.slug ? undefined : "_blank"}
              rel={story.slug ? undefined : "noopener noreferrer"}
              className="group flex flex-col w-full rounded-[20px] overflow-hidden bg-white border border-[#E8E4DE] shadow-[0_8px_30px_rgba(0,0,0,0.06)] hover:shadow-[0_12px_40px_rgba(0,0,0,0.12)] hover:-translate-y-1 transition-all duration-300"
            >
              {/* Full 16:9 Uncropped Poster Image Frame (No Overlays Covering Logos/Headline) */}
              <div className="w-full aspect-[16/9] bg-[#FAF8F3] border-b border-[#E8E4DE] overflow-hidden flex items-center justify-center">
                {hasImage ? (
                  <img
                    src={story.urlToImage}
                    alt={story.title}
                    onError={() => handleImageError(story.urlToImage)}
                    className="w-full h-full object-contain transition-transform duration-500 group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[#FAF6EE] to-[#EFE5D1] flex items-center justify-center text-xs font-bold text-[#9A8C78]">
                    AMA Connect News
                  </div>
                )}
              </div>

              {/* Clean Below-Image Card Info */}
              <div className="flex flex-col justify-between flex-1 p-3.5 sm:p-4 bg-white">
                <div>
                  <div className="inline-block bg-[#C9A227] rounded-[6px] px-[8px] py-[2.5px] mb-2">
                    <span className="text-white text-[9px] font-bold uppercase tracking-[0.1em]" style={{ fontFamily: "'Inter', sans-serif" }}>LATEST</span>
                  </div>

                  <h4 className="text-[13px] sm:text-[14px] font-bold text-[#2D2219] group-hover:text-[#B8860B] transition-colors leading-[1.35] line-clamp-2" style={{ fontFamily: "'Playfair Display', serif" }}>
                    {story.title}
                  </h4>
                </div>

                <div className="mt-3 pt-2.5 border-t border-gray-100">
                  <div className="flex items-center gap-2">
                    <div className="w-5 h-5 rounded-full bg-[#FAF6EC] border border-[#E9DFCA] flex items-center justify-center shrink-0">
                      <span className="text-[10px] font-bold text-[#B8860B]" style={{ fontFamily: "'Inter', sans-serif" }}>{story.source?.[0] || 'A'}</span>
                    </div>
                    <div className="flex items-center text-[10px] font-medium" style={{ fontFamily: "'Inter', sans-serif" }}>
                      <span className="text-[#413832] truncate max-w-[120px] font-semibold">{story.source || 'AMA Connect'}</span>
                      <span className="text-gray-300 mx-1.5">•</span>
                      <span className="text-gray-500 flex-shrink-0">{timeAgo(story.publishedAt)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
