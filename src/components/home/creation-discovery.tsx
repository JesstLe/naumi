"use client";
import Link from "next/link";
import { ArrowUpRight, Workflow } from "lucide-react";
import { useFeatureAccess } from "@/lib/feature-access/client";
import { OPERATION_WORKFLOW_PRESETS } from "@/lib/canvas/operation-workflows";
import { CachedImage } from "@/components/cached-image";
import styles from "./creation-workbench.module.css";

export function CreationDiscovery() {
  const { can, canPage } = useFeatureAccess();
  if (!can("canvas") || !canPage("/canvas")) return null;

  const featured = OPERATION_WORKFLOW_PRESETS.find((item) => item.featured) ?? OPERATION_WORKFLOW_PRESETS[0];
  const secondary = OPERATION_WORKFLOW_PRESETS.filter((item) => item.id !== featured.id);

  return (
    <section className={styles.workflowSection} aria-label="运营常用工作流" data-testid="operation-workflows-section">
      <div className={styles.workflowHeader}>
        <h2>
          <Workflow aria-hidden="true" />
          常用运营工作流
        </h2>
        <span className={styles.workflowHint}>节点与提示词已预置 · 替换初始图片即可运行</span>
      </div>
      <div className={styles.workflowGrid}>
        <Link
          href={`/canvas?workflow=${encodeURIComponent(featured.id)}`}
          className={styles.workflowFeatured}
          data-testid={`workflow-card-${featured.id}`}
        >
          <CachedImage src={featured.coverImage} alt={featured.title} />
          <div className={styles.workflowFeaturedOverlay}>
            <span className={styles.workflowBadge}>{featured.badge}</span>
            <div className={styles.workflowFeaturedTitle}>
              <strong>{featured.title}</strong>
              <ArrowUpRight aria-hidden="true" />
            </div>
            <p>{featured.summary}</p>
          </div>
        </Link>
        {secondary.map((workflow) => (
          <Link
            key={workflow.id}
            href={`/canvas?workflow=${encodeURIComponent(workflow.id)}`}
            className={styles.workflowCard}
            data-testid={`workflow-card-${workflow.id}`}
          >
            <div className={styles.workflowThumb}>
              <CachedImage src={workflow.coverImage} alt={workflow.title} />
            </div>
            <div className={styles.workflowCardBody}>
              <div className={styles.workflowCardTop}>
                <span className={styles.workflowCardTitle}>{workflow.shortLabel}</span>
                <ArrowUpRight aria-hidden="true" />
              </div>
              <span className={styles.workflowBadge}>{workflow.badge}</span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
