import { useMemo, useState } from 'react';
import { FolderOpen, Search } from 'lucide-react';
import type { BroadcastKind, BroadcastTopic } from '../types/broadcast';

interface CategorySidebarProps {
  kind: BroadcastKind;
  topics: BroadcastTopic[];
  activeTopicId: string;
  loading: boolean;
  onSelectTopic: (topicId: string) => void;
}

export function CategorySidebar({
  kind,
  topics,
  activeTopicId,
  loading,
  onSelectTopic,
}: CategorySidebarProps) {
  const [filterText, setFilterText] = useState('');

  const filteredTopics = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return topics;
    return topics.filter(
      (t) => t.name.toLowerCase().includes(q) || t.id.toLowerCase().includes(q)
    );
  }, [topics, filterText]);

  return (
    <>
      {/* Mobile & Tablet Horizontal Category Rail */}
      <div className="lg:hidden">
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
          {loading && topics.length === 0
            ? Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-10 w-24 shrink-0 animate-pulse rounded-xl bg-white/5"
                />
              ))
            : filteredTopics.slice(0, 80).map((topic) => {
                const selected = topic.id === activeTopicId;
                return (
                  <button
                    key={topic.id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => onSelectTopic(topic.id)}
                    className={`shrink-0 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold min-h-[42px] active:scale-95 tv-focus-target ${
                      selected
                        ? 'bg-[#E50914] text-white shadow-[0_0_18px_-6px_rgba(229,9,20,0.9)]'
                        : 'bg-[#121218] border border-white/10 text-zinc-300 hover:border-[#E50914]/50 hover:text-white'
                    }`}
                  >
                    {topic.name}
                  </button>
                );
              })}
        </div>
      </div>

      {/* Desktop & Smart TV Clean Sidebar */}
      <aside className="hidden lg:flex lg:w-60 xl:w-64 lg:shrink-0 lg:flex-col rounded-2xl bg-[#121218] border border-white/10 overflow-hidden max-h-[calc(100vh-5.5rem)] sticky top-20">
        <div className="p-3 border-b border-white/8">
          <div className="relative">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={kind === 'tv' ? 'تصفية الباقات...' : 'تصفية الإذاعات...'}
              className="w-full rounded-xl bg-[#08080C] border border-white/10 py-2 pr-8 pl-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-1 focus:ring-[#E50914]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loading && topics.length === 0 ? (
            <div className="space-y-1.5 p-1">
              {Array.from({ length: 10 }).map((_, idx) => (
                <div key={idx} className="h-9 animate-pulse rounded-xl bg-white/5" />
              ))}
            </div>
          ) : filteredTopics.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-zinc-500">
              <FolderOpen className="mb-2 h-5 w-5 text-zinc-600" />
              <span>لا توجد باقات</span>
            </div>
          ) : (
            filteredTopics.map((topic) => {
              const selected = topic.id === activeTopicId;
              return (
                <button
                  key={topic.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onSelectTopic(topic.id)}
                  className={`flex w-full items-center rounded-xl px-3.5 py-2.5 text-right text-xs font-bold active:scale-[0.98] tv-focus-target ${
                    selected
                      ? 'bg-[#E50914] text-white shadow-[0_0_16px_-6px_rgba(229,9,20,0.85)]'
                      : 'text-zinc-300 hover:bg-white/6 hover:text-white'
                  }`}
                >
                  <span className="truncate">{topic.name}</span>
                </button>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
}
