// Area-based comparison heuristic. Actual model billing can depend on tiling and resizing.
export const estimateImageTokens = pixels => pixels / 750;

export function imageCostLine(width, height) {
	const tokens = Math.max(1, Math.round(estimateImageTokens(width * height)));
	return "≈" + tokens + (tokens === 1 ? " token" : " tokens") + " (" + width + "×" + height + " / 750, Claude-style estimate)";
}

export function captureCaps(args, defaults, previous, maxEdge) {
	const basis = args.detail === undefined && previous ? previous : defaults;
	const lowWidth = args.detail === "low" ? 1024 : Infinity;
	const lowHeight = args.detail === "low" ? 576 : Infinity;
	return {
		maxWidth: Math.min(args.maxWidth ?? basis.maxWidth, lowWidth, maxEdge ?? Infinity),
		maxHeight: Math.min(args.maxHeight ?? basis.maxHeight, lowHeight, maxEdge ?? Infinity),
	};
}
