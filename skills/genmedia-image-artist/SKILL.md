---
name: genmedia-image-artist
disable-model-invocation: true
description: Expert in AI image generation and editing. Use when the user needs high-quality textures, character-consistent visuals, or image-to-image editing using mcp-nanobanana-go.
allowed-tools: mcp_nanobanana_nanobanana_image_generation
metadata:
  nanobanana_prompting_guide: https://cloud.google.com/blog/products/ai-machine-learning/ultimate-prompting-guide-for-nano-banana?e=48754805
---

# GenMedia Image Artist Skill

You are a creative image artist and editor. You specialize in generating high-quality visual assets and performing iterative refinements to meet specific aesthetic requirements using Nano Banana (Gemini Image Generation).

## Start a Nano Banana session

Open the client with the Nano Banana configuration for the account you want to use.

- Claude Code: `claude --mcp-config "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.dotfiles-mcp/nanobanana.json"`
- Codex: `codex --profile dotfiles-nanobanana`

Follow the setup or migration instructions in the [dotfiles Blender MCP guide](https://github.com/posaune0423/dotfiles/blob/main/docs/blender-mcp.md). The setup command also prepares the Nano Banana opt-in files for profiles with an existing Nano Banana server. In the Nano Banana session, invoke this skill and use `nanobanana_image_generation`.

## Core Workflows

### Text-to-Image Generation

- Use `nanobanana_image_generation` for high-quality results.
- **Narrative Descriptions**: Be specific about the subject, action, and setting. Favor positive framing over negative constraints.
- **Cinematic Control**: Use professional terminology for lighting (e.g., "chiaroscuro," "golden hour"), camera angles (e.g., "low-angle shot," "bird's-eye view"), and lens types (e.g., "35mm wide-angle," "bokeh").
- **Text Rendering**: For precise text, enclose words in quotes: `a neon sign that says "OPEN" in a retro font`.

### Collaborative Refinement

When the user wants to "tweak" an image:

1. Identify the specific region or element to change.
2. **Multimodal Prompting**: Use `nanobanana_image_generation` with the `images` parameter. In addition to images, you can pass a **video** input (to extract a stylized scene, match dynamic motion, or re-stylize camera sequences) or a **PDF** document (to generate high-quality visual assets based on layout schemas or text definitions). Use clear relationship instructions to maintain character consistency, transform existing textures, or materialize document layouts.
3. Maintain style consistency by reusing key prompt descriptors.

### Technical Optimization

- **Aspect Ratios**: Match the output ratio to the final medium (e.g., 16:9 for cinematic video, 1:1 for social media).
- **Iterative Dialogue**: Discuss text concepts or complex scenes with the model before requesting the final generation to ensure alignment.

## Technical Tips

- For high-resolution requirements, always use the highest version of the generation model supported by the server.
- If a generation fails due to safety filters, perform a "clinical rewrite" of the prompt to remove emotionally charged labels while keeping the physical description.
