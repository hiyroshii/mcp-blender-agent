/**
 * Bake + image tools (B4).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { passthroughPost, registerTools } from "../tool-helpers.js";

export function registerBakeTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "bake_setup_target_image",
      description:
        "Create an Image and a selected ImageTexture node on a material so the next bake lands here.",
      inputSchema: {
        objectName: z.string().describe("Mesh object."),
        materialName: z.string().describe("Material owning the destination image node."),
        imageName: z.string().optional().describe("Image datablock name."),
        width: z.number().int().min(64).optional().describe("Width (default 1024)."),
        height: z.number().int().min(64).optional().describe("Height (default 1024)."),
      },
      handler: passthroughPost("/bake/setup_target_image"),
    },
    {
      name: "bake_validate",
      description:
        "Preflight a bake without running it (Phase 7): checks mesh, UV layer, material and the active target image node separately, so a failure says exactly what to fix. Run before bake_run.",
      inputSchema: {
        objectName: z.string().describe("Object to validate."),
      },
      handler: passthroughPost("/bake/validate"),
    },
    {
      name: "bake_run",
      description:
        "Run a Cycles bake. Engine is set to CYCLES first. Use bake_setup_target_image first. With verify:true the result includes sampled pixel statistics of the target image before/after and whether it changed.",
      inputSchema: {
        objectName: z.string().describe("Object to bake."),
        verify: z.boolean().optional().describe("Report before/after pixel statistics of the target image (Phase 7)."),
        type: z
          .enum([
            "COMBINED",
            "AO",
            "SHADOW",
            "NORMAL",
            "UV",
            "ROUGHNESS",
            "EMIT",
            "ENVIRONMENT",
            "DIFFUSE",
            "GLOSSY",
            "TRANSMISSION",
            "POSITION",
          ])
          .describe("Bake pass type."),
        samples: z.number().int().min(1).optional().describe("Cycles samples."),
        useSelectedToActive: z.boolean().optional().describe("High→low transfer bake."),
        margin: z.number().int().nonnegative().optional().describe("Bake margin (default 16)."),
        marginType: z.enum(["EXTEND", "ADJACENT_FACES"]).optional().describe("Margin algorithm."),
        useClear: z.boolean().optional().describe("Clear image before bake (default true)."),
      },
      handler: passthroughPost("/bake/run", { timeoutMs: 900_000 }),
    },
    {
      name: "image_list",
      description:
        "List every image datablock with size, colorspace, filepath and users (Phase 7 texture inventory).",
      inputSchema: {},
      handler: passthroughPost("/image/list"),
    },
    {
      name: "image_inspect",
      description: "Detail for one image datablock: size, colorspace, source, users, hasData.",
      inputSchema: {
        imageName: z.string().describe("Image datablock name."),
      },
      handler: passthroughPost("/image/inspect"),
    },
    {
      name: "image_set_colorspace",
      description:
        "Set an image's colorspace. Data maps (roughness, normal, metallic) must be 'Non-Color'; color maps 'sRGB'. A wrong colorspace is a silent quality bug — check with image_inspect.",
      inputSchema: {
        imageName: z.string().describe("Image datablock name."),
        colorspace: z.string().describe("e.g. 'sRGB', 'Non-Color', 'Linear'."),
      },
      handler: passthroughPost("/image/set_colorspace"),
    },
    {
      name: "image_save_as",
      description: "Save a bpy.data.image to disk.",
      inputSchema: {
        imageName: z.string().describe("Image datablock name."),
        filepath: z.string().describe("Absolute output filepath."),
        fileFormat: z
          .enum(["PNG", "JPEG", "OPEN_EXR", "TIFF", "TARGA"])
          .optional()
          .describe("File format (default PNG)."),
      },
      handler: passthroughPost("/image/save_as"),
    },
  ]);
}
