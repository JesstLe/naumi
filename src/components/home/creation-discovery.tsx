"use client";
import Link from "next/link";
import { ArrowUpRight, ChevronsLeftRight } from "lucide-react";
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
            <div className={styles.workflowMedia} aria-hidden="true">
              <CachedImage
                src={workflow.coverImage}
                alt={workflow.title}
                className={styles.workflowAfterImg}
              />
              <div className={styles.workflowBeforeLayer} data-workflow-before-layer="">
                <CachedImage
                  src={workflow.beforeImage}
                  alt=""
                  className={styles.workflowBeforeImg}
                />
              </div>
              <div className={styles.workflowSplitLine} data-workflow-split-line="">
                <span className={styles.workflowSplitKnob}>
                  <ChevronsLeftRight aria-hidden="true" />
                </span>
              </div>
              <div className={styles.workflowBeforePip} data-workflow-before-pip="">
                <CachedImage src={workflow.beforeImage} alt="" className={styles.workflowBeforePipImg} />
                <span>原图</span>
              </div>
              <div className={styles.workflowCompareTags} data-workflow-compare-tags="">
                <span className={styles.workflowTagBefore}>{workflow.beforeTag}</span>
                <span className={styles.workflowTagAfter}>{workflow.afterTag}</span>
              </div>
            </div>
            <div className={styles.workflowCardOverlay}>
              <div className={styles.workflowCardTop}>
                <span className={styles.workflowCardTitle}>{workflow.shortLabel}</span>
                <ArrowUpRight className={styles.workflowCardArrow} aria-hidden="true" />
              </div>
              <div className={styles.workflowCardMetaWrap}>
                <span className={styles.workflowCardMeta}>{workflow.badge}</span>
              </div>
              <div className={styles.workflowCardIntroWrap} data-workflow-intro="">
                <div className={styles.workflowCardIntroInner}>
                  <p className={styles.workflowCardSummary}>{workflow.summary}</p>
                </div>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
