import { getLinkpath, Notice, parseYaml, TFile } from "obsidian";
import {
	PluginIntegration,
	PatternDescriptor,
	PatternMatch,
	CompileContext,
	IntegrationCompileResult,
} from "./types";
import { isPluginEnabled } from "src/utils/utils";

const EMBED_CODE_FILE_PLUGIN_ID = "embed-code-file";

const urlRegex =
	/^(https?:\/\/(?:www\.|(?!www))[a-zA-Z0-9][a-zA-Z0-9-]+[a-zA-Z0-9]\.[^\s]{2,}|www\.[a-zA-Z0-9][a-zA-Z0-9-]+[a-zA-Z0-9]\.[^\s]{2,}|https?:\/\/(?:www\.|(?!www))[a-zA-Z0-9]+\.[^\s]{2,}|www\.[a-zA-Z0-9]+\.[^\s]{2,})$/i;

function isUrl(text: string): boolean {
	return new RegExp(urlRegex).test(text);
}

/**
 * Surrounds the input with a callout block.
 * The depth of the callout block is determined by the depth parameter.
 *
 * @param input - The input text to surround with a callout block.
 * @param depth - The depth of the callout block (default is 1).
 * @returns The input text surrounded by a callout block.
 */
function surroundWithCalloutBlock(input: string, depth: number = 1): string {
	const tmp = input.split("\n");

	const calloutSymbol = "> ".repeat(depth);

	return " " + tmp.join(`\n${calloutSymbol}`);
}

/**
 * Checks if a query is inside a callout block.
 * Removes the callout symbols and re-join sanitized parts.
 * Also returns the boolean that indicates if the query was inside a callout.
 *
 * @param query - The query to sanitize.
 * @returns
 */
function sanitizeQuery(query: string): {
	isInsideCalloutDepth: number;
	finalQuery: string;
} {
	let isInsideCalloutDepth = 0;
	const parts = query.split("\n");
	const sanitized = [];

	for (const part of parts) {
		let depthPivot = 0;

		if (part.startsWith(">")) {
			depthPivot += 1;
			let intermediate = part.substring(1).trim();

			while (intermediate.startsWith(">")) {
				intermediate = intermediate.substring(1).trim();
				depthPivot += 1;
			}
			sanitized.push(intermediate);
		} else {
			sanitized.push(part);
		}
		isInsideCalloutDepth = Math.max(isInsideCalloutDepth, depthPivot);
	}
	let finalQuery = query;

	if (isInsideCalloutDepth > 0) {
		finalQuery = sanitized.join("\n");
	}

	return { isInsideCalloutDepth, finalQuery };
}

function analyseSrcLines(str: string): number[] {
	str = str.replace(/\s*/g, "");
	const result: number[] = [];

	const strs = str.split(",");

	strs.forEach((it) => {
		if (/\w+-\w+/.test(it)) {
			const left = Number(it.split("-")[0]);
			const right = Number(it.split("-")[1]);

			for (let i = left; i <= right; i++) {
				result.push(i);
			}
			result.push(0); // three dots
		} else {
			result.push(Number(it));
			result.push(0); // three dots
		}
	});

	return result;
}

function extractSrcLines(fullSrc: string, srcLinesNum: number[]): string {
	let src = "";

	const fullSrcLines = fullSrc.split("\n");
	const fullSrcLinesLen = fullSrcLines.length;

	srcLinesNum.forEach((lineNum, index, arr) => {
		if (lineNum > fullSrcLinesLen) {
			arr.splice(index, 1);
		}
	});

	srcLinesNum.forEach((lineNum, index, arr) => {
		if (lineNum == 0 && arr[index - 1] == 0) {
			arr.splice(index, 1);
		}
	});

	srcLinesNum.forEach((lineNum, index) => {
		if (lineNum > fullSrcLinesLen) {
			return;
		}

		if (
			index == srcLinesNum.length - 1 &&
			lineNum == 0 &&
			srcLinesNum[index - 1] == fullSrcLinesLen
		) {
			return;
		}

		if (index == 0 && lineNum != 1) {
			src = "..." + "\n" + fullSrcLines[lineNum - 1];

			return;
		}

		// zeros is dots (analyseSrcLines)
		if (lineNum == 0) {
			src = src + "\n" + "...";

			return;
		}

		if (index == 0) {
			src = fullSrcLines[lineNum - 1]!;
		} else {
			src = src + "\n" + fullSrcLines[lineNum - 1];
		}
	});

	return src;
}

export const EmbedCodeFileIntegration: PluginIntegration = {
	id: "embed-code-file",
	name: "Embed Code File",
	settingKey: "useEmbedCodeFile",
	isVaultDependent: true,
	priority: 100,
	category: "community",

	assets: {
		//scss: autoCardLinkScss,
	},

	isAvailable(): boolean {
		return isPluginEnabled(EMBED_CODE_FILE_PLUGIN_ID);
	},

	getPatterns(): PatternDescriptor[] {
		return [
			{
				id: "embed-",
				pattern: /(?:```|~~~)(embed-)(?<lang>\w*)\s(?<yaml>.+?)(?:```|~~~)/gms,
				type: "block",
			},
		]; 
	},

	async compile(
		match: PatternMatch,
		context: CompileContext,
	): Promise<IntegrationCompileResult> {

		const query = match.captures[0];

		if (!query) return { text: match.fullMatch, successful: false };

		let replacedText = match.fullMatch;

		try {

			const block = match.fullMatch;
			const lang = match.captures[1];
			const yaml = match.captures[2];

			const { isInsideCalloutDepth, finalQuery } = sanitizeQuery(yaml!);

			let fullSrc = "";
			let src = "";

			let metaYaml: any;

			try {
				metaYaml = parseYaml(finalQuery);
			} catch (e) {
				replacedText = replacedText.replace(
					block,
					"`ERROR: invalid embedding (invalid YAML)`",
				);

				return { text: replacedText, successful: false };
			}

			let srcPath = metaYaml.PATH;

			if (!srcPath) {
				replacedText = replacedText.replace(
					block,
					"`ERROR: invalid source path`",
				);

				return { text: replacedText, successful: false };
			}

			if (
				srcPath.startsWith("https://") ||
				srcPath.startsWith("http://")
			) {
				try {
					const httpResp = await requestUrl({
						url: srcPath,
						method: "GET",
					});
					fullSrc = httpResp.text;
				} catch (e) {
					const errMsg = `\`ERROR: could't fetch '${srcPath}'\``;
					replacedText = replacedText.replace(block, errMsg);

					return { text: replacedText, successful: true };
				}
			} else if (srcPath.startsWith("vault://")) {
				srcPath = srcPath.replace(/^(vault:\/\/)/, "");

				const tFile = context.app.vault.getAbstractFileByPath(srcPath);

				if (tFile instanceof TFile) {
					fullSrc = await context.app.vault.read(tFile);
				} else {
					const errMsg = `\`ERROR: could't read file '${srcPath}'\``;
					replacedText = replacedText.replace(block, errMsg);

					return { text: replacedText, successful: false };;
				}
			} else {
				const errMsg =
					"`ERROR: invalid source path, use 'vault://...' or 'http[s]://...'`";
				replacedText = replacedText.replace(block, errMsg);

				return { text: replacedText, successful: false };
			}

			let srcLinesNum: number[] = [];
			const srcLinesNumString = metaYaml.LINES;

			if (srcLinesNumString) {
				srcLinesNum = analyseSrcLines(srcLinesNumString);
			}

			if (srcLinesNum.length == 0) {
				src = fullSrc;
			} else {
				src = extractSrcLines(fullSrc, srcLinesNum);
			}

			let title = metaYaml.TITLE;

			if (!title) {
				title = srcPath;
			}

			let options = metaYaml.OPTIONS;

			if (!options) {
				options = 'title="' + title + '"';
			}

			if (isInsideCalloutDepth > 0) {
				const calloutSymbol = "> ".repeat(isInsideCalloutDepth);
				src = surroundWithCalloutBlock(src, isInsideCalloutDepth);

				replacedText = replacedText.replace(
					block,
					"```" +
						lang +
						" " +
						options +
						"\n" +
						calloutSymbol +
						src +
						"\n" +
						calloutSymbol +
						"```",
				);
			} else {
				replacedText = replacedText.replace(
					block,
					"```" + lang + " " + options + "\n" + src + "\n```",
				);
			}
		

			return { text: replacedText, successful: true };

		} catch (error) {
			console.debug(error);

			new Notice(
				"Quartz Syncer: Failed to render embeded code file. Check console for details.",
			);

			return { text: match.fullMatch, successful: false };
		}
	},
};
