"use client";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useFeatureAccess } from "@/lib/feature-access/client";
import { OPERATION_WORKFLOW_PRESETS } from "@/lib/canvas/operation-workflows";
import { CachedImage } from "@/components/cached-image";
import styles from "./creation-workbench.module.css";

export function CreationDiscovery() {
  const { can, canPage } = useFeatureAccess();
  if (!can("canvas") || !canPage("/canvas")) return null;

  return (
    <section className={styles.workflowSection} aria-label="运营常用工作流" data-testid="operation-workflows-section">
      <div className={styles.workflowGrid}>
        {OPERATION_WORKFLOW_PRESETS.map((workflow) => (
          <Link
            key={workflow.id}
            href={`/canvas?workflow=${encodeURIComponent(workflow.id)}`}
            className={styles.workflowCard}
            data-testid={`workflow-card-${workflow.id}`}
          >
            <CachedImage src={workflow.coverImage} alt={workflow.title} />
            <div className={styles.workflowCardOverlay}>
              <div className={styles.workflowCardTop}>
                <span className={styles.workflowCardTitle}>{workflow.shortLabel}</span>
                <ArrowUpRight className={styles.workflowCardArrow} aria-hidden="true" />
              </div>
              <span className={styles.workflowCardMeta}>{workflow.badge}</span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
