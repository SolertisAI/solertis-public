"use client";

import { useState, useEffect } from "react";
import { ArrowLeft, ChevronUp, MessageCircle, Send } from "lucide-react";
import { buildAvatarUrl } from "@/data/profile";
import { discussionService } from "@/services/discussionService";
import type { ApiDiscussion, ApiDiscussionComment } from "@/types/api";
import { useDiscussionDetail } from "@/hooks/useDiscussionDetail";
import { useGuestGuard } from "@/hooks/useGuestGuard";

interface DiscussionDetailProps {
  discussionId: string;
  onBack: () => void;
}

export function DiscussionDetail({ discussionId, onBack }: DiscussionDetailProps) {
  const { requireAuth } = useGuestGuard();
  const { data, isLoading: loading } = useDiscussionDetail(discussionId);

  const [discussion, setDiscussion] = useState<ApiDiscussion | null>(null);
  const [comments, setComments] = useState<ApiDiscussionComment[]>([]);
  const [newComment, setNewComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (data) {
      setDiscussion(data.discussion);
      setComments(data.comments);
    }
  }, [data]);

  const handleToggleVote = async () => {
    if (!discussion) return;
    if (!requireAuth("guest.reason.vote")) return;
    try {
      const res = await discussionService.toggleVote(discussion.id);
      setDiscussion({ ...discussion, votes: res.votes });
    } catch (err) {
      console.error(err);
    }
  };

  const handleCommentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireAuth("guest.reason.comment")) return;
    if (!newComment.trim() || !discussion) return;
    
    setSubmitting(true);
    try {
      const comment = await discussionService.addComment(discussion.id, newComment);
      setComments((prev) => [...prev, comment]);
      setNewComment("");
      setDiscussion(prev => prev ? { ...prev, replies_count: prev.replies_count + 1 } : prev);
    } catch (err) {
      console.error(err);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-white/50 mono">Loading discussion...</div>;
  }

  if (!discussion) {
    return <div className="p-8 text-center text-red-500 mono">Discussion not found.</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <button 
        onClick={onBack}
        className="flex items-center gap-2 self-start text-xs font-bold uppercase tracking-widest text-white/50 hover:text-white transition-colors"
      >
        <ArrowLeft className="w-4 h-4" /> Back to Discussions
      </button>

      {/* Main Discussion Post */}
      <div className="bg-[#111114] border border-white/5 p-6 rounded-sm">
        <div className="flex gap-4">
          <div className="flex flex-col items-center gap-2">
            <button 
              type="button"
              aria-label={`Votar discusión (${discussion.votes} votos)`}
              onClick={handleToggleVote}
              className="flex flex-col items-center p-2 rounded hover:bg-white/5 text-white/50 hover:text-[var(--accent-cyan)] transition-colors"
            >
              <ChevronUp className="w-6 h-6" />
              <span className="font-bold text-sm">{discussion.votes}</span>
            </button>
          </div>
          
          <div className="flex-grow min-w-0">
            <div className="flex items-center gap-3 mb-2">
               <img
                   src={buildAvatarUrl((discussion.users?.avatar_style || "avataaars") as any, discussion.users?.avatar_seed || discussion.users?.username || "default", "000000", discussion.users?.avatar_url)}
                  alt="User Avatar"
                  className="w-8 h-8 rounded-full border border-white/10 bg-black"
                />
               <span className="font-bold text-sm text-[var(--accent-cyan)]">{discussion.users?.username}</span>
               <span className="text-xs text-white/40 mono">{new Date(discussion.created_at).toLocaleString()}</span>
            </div>
            <h1 className="text-2xl font-bold mb-4">{discussion.title}</h1>
            <p className="text-white/80 whitespace-pre-wrap">{discussion.description}</p>
            
            <div className="flex gap-2 mt-4">
              {discussion.tags.map(tag => (
                <span key={tag} className="text-[10px] uppercase font-bold tracking-widest bg-white/5 px-2 py-1 border border-white/10 rounded-sm text-white/50">
                  {tag}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Comments Section */}
      <h3 className="text-lg font-bold flex items-center gap-2 uppercase tracking-widest pixel-clean mt-4">
        <MessageCircle className="w-5 h-5 text-[var(--accent-cyan)]" /> {discussion.replies_count} Comments
      </h3>
      
      <div className="flex flex-col gap-4">
        {comments.map((c) => (
          <div key={c.id} className="bg-[#0a0a0c] border border-white/5 p-4 rounded-sm flex gap-4">
             <img
                  src={buildAvatarUrl((c.users?.avatar_style || "avataaars") as any, c.users?.avatar_seed || c.users?.username || "default", "000000", c.users?.avatar_url)}
                  alt="User Avatar"
                  className="w-8 h-8 rounded-full border border-white/10 bg-black flex-shrink-0"
                />
             <div className="flex-grow min-w-0">
               <div className="flex items-center gap-2 mb-2">
                 <span className="font-bold text-sm text-[var(--accent-cyan)]">{c.users?.username}</span>
                 <span className="text-xs text-white/40 mono">{new Date(c.created_at).toLocaleString()}</span>
               </div>
               <p className="text-white/80 text-sm whitespace-pre-wrap">{c.content}</p>
             </div>
          </div>
        ))}
      </div>

      {/* New Comment Form */}
      <form onSubmit={handleCommentSubmit} className="mt-4 bg-[#111114] border border-white/5 p-4 rounded-sm flex flex-col gap-3">
         <label htmlFor="discussion-new-comment" className="sr-only">
           Escribe un comentario
         </label>
         <textarea
           id="discussion-new-comment"
           name="comment"
           aria-label="Escribe un comentario"
           value={newComment}
           onChange={(e) => setNewComment(e.target.value)}
           placeholder="Leave a comment..."
           className="bg-black/50 border border-white/10 p-3 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)] min-h-[100px] resize-y rounded-sm"
           required
         />
         <button 
           type="submit" 
           disabled={submitting}
           className="self-end bg-[var(--accent-cyan)]/20 hover:bg-[var(--accent-cyan)]/30 border border-[var(--accent-cyan)]/50 text-[var(--accent-cyan)] px-4 py-2 font-bold text-xs uppercase tracking-widest flex items-center gap-2 transition-colors disabled:opacity-50"
         >
           <Send className="w-4 h-4" /> {submitting ? "Posting..." : "Post Comment"}
         </button>
      </form>

    </div>
  );
}
