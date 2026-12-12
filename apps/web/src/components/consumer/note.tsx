'use client';

import { blogSchema } from '@dianping/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { humanizeErrorMessage } from '../../lib/labels';
import { AppShell } from '../shell/app-shell';
import { Skeleton } from '../ui/motion';
import { consumerJson, javaData, ShopArt } from './canvas';
import styles from './consumer.module.css';
import { cleanBlogText, formatDisplayTime } from './format';

export function ConsumerNote({ id }: { id: string }) {
  const note = useQuery({
    queryKey: ['consumer-note', id],
    queryFn: async () =>
      javaData(
        blogSchema,
        await consumerJson('blogs/' + encodeURIComponent(id)),
      ),
  });
  return (
    <AppShell active="note">
      <div className={styles.root + ' od-scroll-page'}>
        <article className="c-note-shell">
          <Link
            href="/"
            prefetch={false}
            className="c-note-back"
            aria-label="返回附近"
          >
            ← 返回附近
          </Link>
          {note.isPending && (
            <div className="c-note-skeleton" aria-label="正在加载探店笔记">
              <Skeleton style={{ height: 32, width: '72%' }} />
              <Skeleton style={{ height: 16, width: '40%', marginTop: 10 }} />
              <Skeleton className="c-note-skeleton-cover" />
              <Skeleton style={{ height: 16, width: '100%', marginTop: 16 }} />
              <Skeleton style={{ height: 16, width: '92%', marginTop: 8 }} />
              <Skeleton style={{ height: 16, width: '80%', marginTop: 8 }} />
            </div>
          )}
          {note.isError && (
            <div role="alert" className="c-gap">
              <p>{humanizeErrorMessage(note.error.message)}</p>
              <button
                type="button"
                className="secondary"
                onClick={() => void note.refetch()}
              >
                重新加载
              </button>
            </div>
          )}
          {!note.isPending && !note.isError && !note.data && (
            <div className="c-empty-inline">
              <div>
                <strong>未找到该探店笔记</strong>
                <p className="muted" style={{ margin: '4px 0 0' }}>
                  该笔记可能已删除或尚未公开发布。
                </p>
              </div>
              <Link href="/" prefetch={false} className="c-text-btn">
                返回附近逛逛 →
              </Link>
            </div>
          )}
          {note.data && (
            <div className="od-fade-in">
              <h1>{note.data.title}</h1>
              <p className="c-note-meta tabular">
                <span>{note.data.name ?? '附近居民'}</span>
                <span>· {formatDisplayTime(note.data.createTime)}</span>
                {note.data.liked != null && <span>· ♡ {note.data.liked}</span>}
              </p>
              <div className="c-note-cover">
                <ShopArt
                  shop={{ name: note.data.title, images: note.data.images }}
                />
              </div>
              <p className="c-note-body">{cleanBlogText(note.data.content)}</p>
              <div className="c-note-source">
                <span>笔记 #{note.data.id}</span>
                <span>·</span>
                <Link
                  href={`/?shopId=${encodeURIComponent(note.data.shopId)}`}
                  prefetch={false}
                  aria-label={`查看关联门店 #${note.data.shopId}`}
                >
                  查看关联门店与店内好券 →
                </Link>
              </div>
            </div>
          )}
        </article>
      </div>
    </AppShell>
  );
}
