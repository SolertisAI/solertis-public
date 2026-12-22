"use client";

import { Star, GitFork } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/format";

interface StarRatingProps {
  rating: number;
  maxStars?: number;
  size?: "sm" | "md" | "lg";
  showValue?: boolean;
  reviewCount?: number;
  className?: string;
}

const sizeMap = {
  sm: "h-3.5 w-3.5",
  md: "h-4 w-4",
  lg: "h-5 w-5",
};

const textSizeMap = {
  sm: "text-xs",
  md: "text-sm",
  lg: "text-base",
};

export function StarRating({
  rating,
  size = "md",
  reviewCount,
  className,
}: StarRatingProps) {
  return (
    <div className={cn("flex items-center gap-2 text-muted-foreground", className)}>
      <div className="flex items-center gap-1">
        <Star className={cn(sizeMap[size], "fill-amber-400 text-amber-400")} />
        <span className={cn("font-medium text-foreground/80", textSizeMap[size])}>
          {formatCount(rating)}
        </span>
      </div>
      {reviewCount !== undefined && (
        <>
          <span className="text-muted-foreground/30 font-normal">·</span>
          <div className="flex items-center gap-1">
            <GitFork className={cn(sizeMap[size], "text-muted-foreground/50")} />
            <span className={cn("font-medium text-foreground/80", textSizeMap[size])}>
              {formatCount(reviewCount)}
            </span>
          </div>
        </>
      )}
    </div>
  );
}