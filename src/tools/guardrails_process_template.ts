import { parse as parseYaml } from "yaml";
import { logger } from '../services/pinoLogger.js';
import { formatToolResponse, errorResponse } from '../utils/responseFormatter.mjs';
import { redactCredentials } from '../utils/credentialRedaction.js';
import { renderTemplateSandboxed } from '../utils/templateSandbox.js';
import type { GuardrailsTool } from "./types.js";

type ProcessTemplateInput = {
  template: string;
  input: Record<string, any>;
};

export const tool: GuardrailsTool = {
  name: "guardrails_process_template",
  description: "Process input data through a Nunjucks template. The input data is made available as $ in the template. The template must return valid YAML.",
  inputSchema: {
    type: "object",
    properties: {
      template: {
        type: "string",
        description: "The Nunjucks template to process"
      },
      input: {
        type: "object",
        description: "The input data to make available as $ in the template"
      }
    },
    required: ["template", "input"],
    additionalProperties: false
  },
  handler: async ({ template, input }: ProcessTemplateInput) => {
    try {
      // Process the template with input data, in a locked-down child process
      // (see templateSandbox.ts): the template is the model's, not ours.
      const rendered = await renderTemplateSandboxed(template, input);
      if (!rendered.ok) {
        const message = redactCredentials(rendered.error);
        logger.error("Error processing template:", message);
        return errorResponse(message);
      }
      const result = redactCredentials(rendered.output);

      // Validate that the output is valid YAML
      try {
        parseYaml(rendered.output);
      } catch (error) {
        const message = redactCredentials((error as Error).message);
        logger.error("Invalid YAML output:", message);
        return errorResponse(`Template output is not valid YAML: ${message}`);
      }

      logger.debug("Template processed successfully:", result);
      return formatToolResponse(result);
    } catch (error) {
      const errorMessage = redactCredentials(error instanceof Error ? error.message : String(error));
      logger.error("Error processing template:", errorMessage);
      return errorResponse(errorMessage);
    }
  }
};
