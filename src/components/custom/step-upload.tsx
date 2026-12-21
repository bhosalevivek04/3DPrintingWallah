"use client";

import React from "react";
import { UploadedModelMetadata, ReferenceImageMetadata } from "@/types/custom-print";
import { CustomModelPreview } from "@/components/custom/custom-model-preview";
import { ModelFileUploader } from "@/components/custom/model-file-uploader";

interface StepUploadProps {
  modelFile: UploadedModelMetadata | null;
  onModelChange: (model: UploadedModelMetadata | null) => void;
  onModelProcessingChange: (processing: boolean) => void;
  referenceImages: ReferenceImageMetadata[];
  onReferenceImagesChange: (images: ReferenceImageMetadata[]) => void;
}

export function StepUpload({
  modelFile,
  onModelChange,
  onModelProcessingChange,
  referenceImages,
  onReferenceImagesChange,
}: StepUploadProps) {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid items-start gap-5 lg:grid-cols-[1.25fr_1fr]">
        <div className="flex min-w-0 flex-col gap-4">
          <div>
            <h3 className="text-lg font-bold tracking-tight text-foreground">Upload your 3D model</h3>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              Select a file from your device or drop it into the upload area.
            </p>
          </div>
          <ModelFileUploader
            modelFile={modelFile}
            onModelChange={onModelChange}
            onModelProcessingChange={onModelProcessingChange}
            referenceImages={referenceImages}
            onReferenceImagesChange={onReferenceImagesChange}
          />
        </div>
        <div className="min-w-0">
          <CustomModelPreview modelFile={modelFile} />
        </div>
      </div>
    </div>
  );
}
