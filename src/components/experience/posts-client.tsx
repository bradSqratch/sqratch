"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { ExperienceShell, GatePanel, LoadingView, ErrorView, PageCard } from "@/components/experience/experience-shell";
import { useExperience } from "@/components/experience/use-experience";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { COMMENT_BODY_MAX_LENGTH, POST_BODY_MAX_LENGTH, POST_TITLE_MAX_LENGTH } from "@/lib/community-content-limits";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";

type PostsResponse = {
  experience: {
    id: string;
    slug: string;
    title: string;
  };
  creator: {
    displayName: string;
  };
  canCreate: boolean;
  posts: Array<{
    id: string;
    title: string | null;
    body: string;
    isPinned: boolean;
    createdAt: string;
    commentCount: number;
  }>;
};

type Comment = {
  id: string;
  body: string;
  createdAt: string;
  canDelete?: boolean;
  user: {
    id: string;
    name: string;
  };
};

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

function PostCard({
  post,
  canComment,
}: {
  post: PostsResponse["posts"][number];
  canComment: boolean;
}) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentDeletingId, setCommentDeletingId] = useState<string | null>(null);
  const [commentSaving, setCommentSaving] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  useUnsavedChanges(commentDraft.trim().length > 0);

  // The in-flight flag is a ref, not state: two clicks in the same tick both
  // see the same stale state, so only a ref guarantees one request at a time.
  const loadingRef = useRef(false);

  async function loadComments({ force = false }: { force?: boolean } = {}) {
    if (loadingRef.current || (comments && !force)) {
      return;
    }

    loadingRef.current = true;
    setCommentsLoading(true);
    setCommentError(null);

    try {
      const result = await fetchJson<Comment[]>(
        `/api/posts/${post.id}/comments`,
      );
      setComments(result);
    } catch (error) {
      setCommentError(getErrorMessage(error, "Failed to load comments."));
    } finally {
      loadingRef.current = false;
      setCommentsLoading(false);
    }
  }

  async function submitComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!commentDraft.trim() || commentSaving) {
      return;
    }

    setCommentSaving(true);
    setCommentError(null);

    try {
      const created = await fetchJson<Comment>(`/api/posts/${post.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: commentDraft }),
      });

      setCommentDraft("");
      setCommentError(null);
      if (comments) {
        setComments((previous) => [...(previous || []), created]);
      } else {
        // The list was never loaded: appending would show only this comment
        // and hide the rest, so load the full list instead.
        await loadComments({ force: true });
      }
    } catch (error) {
      setCommentError(getErrorMessage(error, "Failed to add comment."));
    } finally {
      setCommentSaving(false);
    }
  }

  async function deleteComment(commentId: string) {
    if (commentDeletingId) {
      return;
    }

    setCommentError(null);
    setCommentDeletingId(commentId);

    try {
      await fetchJson(`/api/posts/${post.id}/comments/${commentId}`, {
        method: "DELETE",
      });
      setComments((previous) =>
        previous?.filter((comment) => comment.id !== commentId) || [],
      );
    } catch (error) {
      setCommentError(getErrorMessage(error, "Failed to delete comment."));
    } finally {
      setCommentDeletingId(null);
    }
  }

  return (
    <div className="rounded-3xl border border-edge/10 bg-inset/20 p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          {post.title && (
            <h3 className="text-xl font-semibold text-brand">
              {post.title}
            </h3>
          )}
          <p className="mt-1 text-sm text-copy-50">{formatDate(post.createdAt)}</p>
        </div>
        {post.isPinned && (
          <span className="rounded-full border border-amber-300/30 bg-amber-400/10 px-3 py-1 text-xs text-amber-700 dark:text-amber-200">
            Pinned
          </span>
        )}
      </div>

      <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-copy-75">
        {post.body}
      </p>

      <div className="mt-5 flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => void loadComments({ force: Boolean(comments) })}
          disabled={commentsLoading}
          className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
        >
          {commentsLoading
            ? "Loading comments..."
            : comments
              ? "Refresh comments"
              : `View comments (${post.commentCount})`}
        </Button>
      </div>

      {commentsLoading && <p role="status" className="mt-4 text-sm text-copy-55">Loading comments...</p>}
      {commentError && <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-300">{commentError}</p>}

      {comments && (
        <div className="mt-5 space-y-3">
          {comments.map((comment) => (
            <div
              key={comment.id}
              className="rounded-2xl border border-edge/10 bg-glass-5 p-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium">{comment.user.name}</p>
                  {comment.canDelete && (
                    <ConfirmDestructive
                      title={`Delete ${comment.user.name}'s comment?`}
                      description="The comment is removed for everyone. This cannot be undone."
                      confirmLabel="Delete comment"
                      onConfirm={() => deleteComment(comment.id)}
                      trigger={
                        <Button
                          type="button"
                          variant="outline"
                          disabled={commentDeletingId === comment.id}
                          className="h-7 rounded-full border-red-200/50 bg-transparent px-3 text-xs text-red-700 dark:text-red-100 hover:bg-red-500/10"
                        >
                          {commentDeletingId === comment.id ? "Deleting..." : "Delete"}
                        </Button>
                      }
                    />
                  )}
                </div>
                <p className="text-xs text-copy-45">
                  {formatDate(comment.createdAt)}
                </p>
              </div>
              <p className="mt-2 text-sm leading-6 text-copy-70">{comment.body}</p>
            </div>
          ))}
        </div>
      )}

      {canComment && (
        <form onSubmit={submitComment} className="mt-5 space-y-3">
          <Textarea
            value={commentDraft}
            onChange={(event) => setCommentDraft(event.target.value)}
            placeholder="Add a comment"
            maxLength={COMMENT_BODY_MAX_LENGTH}
            className="min-h-[110px] border-edge/10 bg-inset/25 text-ink placeholder:text-copy-35"
          />
          <Button
            type="submit"
            disabled={commentSaving || !commentDraft.trim()}
            className="rounded-full border border-[#c73484] bg-[#c73484] text-[#e5e6ea] hover:bg-[#b72f78] hover:text-[#e5e6ea]"
          >
            {commentSaving ? "Posting..." : "Post Comment"}
          </Button>
        </form>
      )}
    </div>
  );
}

export function ExperiencePostsClient({
  experienceSlug,
}: {
  experienceSlug: string;
}) {
  const { data, loading, error, reload } = useExperience(experienceSlug);
  const [postsData, setPostsData] = useState<PostsResponse | null>(null);
  const [postsLoading, setPostsLoading] = useState(false);
  const [postsError, setPostsError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  // The post draft is dirty while it holds text that has not been published.
  useUnsavedChanges(title.trim().length > 0 || body.trim().length > 0);

  useEffect(() => {
    if (!data?.canInteract) {
      return;
    }

    setPostsLoading(true);
    fetchJson<PostsResponse>(`/api/posts?experienceSlug=${experienceSlug}`)
      .then(setPostsData)
      .catch((error) =>
        setPostsError(getErrorMessage(error, "Failed to load posts.")),
      )
      .finally(() => setPostsLoading(false));
  }, [data?.canInteract, experienceSlug]);

  async function submitPost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!postsData?.canCreate || !body.trim()) {
      return;
    }

    setSaving(true);
    setPostsError(null);

    try {
      await fetchJson("/api/posts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          experienceId: postsData.experience.id,
          title,
          body,
        }),
      });

      setTitle("");
      setBody("");
    } catch (error) {
      // The draft stays in the form so the author can retry.
      setPostsError(getErrorMessage(error, "Failed to create post."));
      setSaving(false);
      return;
    }

    try {
      await Promise.all([
        reload(),
        fetchJson<PostsResponse>(`/api/posts?experienceSlug=${experienceSlug}`).then(
          setPostsData,
        ),
      ]);
    } catch (error) {
      setPostsError(
        getErrorMessage(error, "Your post was published, but the feed could not be refreshed. Reload the page."),
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <LoadingView label="Loading posts..." />;
  }

  if (error || !data) {
    return <ErrorView message={error || "Experience not found."} />;
  }

  return (
    <ExperienceShell
      experience={data}
      activeTab="posts"
      actions={
        <div className="rounded-3xl border border-edge/10 bg-inset/20 p-5">
          <p className="text-sm text-copy-55">Posts</p>
          <p className="mt-2 text-3xl font-semibold">{data.counts.posts}</p>
        </div>
      }
    >
      {!data.canInteract ? (
        <GatePanel
          experience={data}
          returnTo={`/x/${data.slug}/posts`}
          title="Posts Are Locked"
          description="Log in and unlock the linked campaign to read the creator feed and join the comments."
        />
      ) : (
        <div className="space-y-6">
          {postsData?.canCreate && (
            <PageCard>
              <h2 className="text-2xl font-semibold text-brand">Publish a post</h2>
              <p className="mt-2 text-sm leading-6 text-copy-70">
                Only the creator who owns this experience can publish new posts.
              </p>

              <form onSubmit={submitPost} className="mt-6 space-y-4">
                <Input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Post title (optional)"
                  maxLength={POST_TITLE_MAX_LENGTH}
                  className="border-edge/10 bg-inset/25 text-ink placeholder:text-copy-35"
                />
                <Textarea
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="Write your update"
                  maxLength={POST_BODY_MAX_LENGTH}
                  className="min-h-[160px] border-edge/10 bg-inset/25 text-ink placeholder:text-copy-35"
                />
                <Button
                  type="submit"
                  disabled={saving || !body.trim()}
                  className="rounded-full border border-[#c73484] bg-[#c73484] text-[#e5e6ea] hover:bg-[#b72f78] hover:text-[#e5e6ea]"
                >
                  {saving ? "Publishing..." : "Publish post"}
                </Button>
              </form>
            </PageCard>
          )}

          {postsLoading && (
            <PageCard>
              <p className="text-sm text-copy-65">Loading post feed...</p>
            </PageCard>
          )}
          {postsError && (
            <PageCard>
              <p className="text-sm text-red-700 dark:text-red-300">{postsError}</p>
            </PageCard>
          )}

          {postsData && postsData.posts.length === 0 && (
            <PageCard>
              <p className="text-sm text-copy-65">No posts published yet.</p>
            </PageCard>
          )}

          {postsData?.posts.map((post) => (
            <PostCard key={post.id} post={post} canComment={data.canInteract} />
          ))}
        </div>
      )}
    </ExperienceShell>
  );
}
