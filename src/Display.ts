import EventEmitter from "node:events";
import process from "node:process";
import ansiRegex from "ansi-regex";
import emojiRegex from "emoji-regex";
import unicodeWidth from "string-width";
import type { DownloadVideo } from "./Downloader.ts";
import type { Video } from "./types/Video.ts";
import { msToShort, timestampToRelativeString } from "./util.ts";

const MARGIN_VERTICAL = 2;
const MARGIN_HORIZONTAL = 4;
const GUTTER = 4;
const SCROLL_BUFFER = 3;

interface DisplayEvents {
	needsData: [];
}

function trueUnicodeWidth(str: string) {
	return unicodeWidth(str.replaceAll(ansiRegex(), ""));
}

export const Screen = {
	VIDEO_LIST: "VIDEO_LIST",
	DOWNLOAD_QUEUE: "DOWNLOAD_QUEUE",
	DOWNLOAD_LOGS: "DOWNLOAD_LOGS"
} as const;

export type Screen = (typeof Screen)[keyof typeof Screen];

export class Display extends EventEmitter<DisplayEvents> {
	activeScreen: Screen;

	left: {
		content: string;
		videoId: string;
		bold: boolean;
		dimmer: boolean;
	}[];
	right: {
		content: string;
		formatting?: string[];
		wrap?: boolean;
		center?: boolean;
		justify?: boolean;
	}[];
	bottom: string[];
	selectedIndex: number;
	private emittedNeedsData: boolean;
	scrollOffset: number;

	downloadQueueTotal: number;
	downloadQueueCompleted: number;
	downloadQueueError: boolean;
	displayDownloadQueue: DownloadVideo[];
	downloadQueueSelectedIndex: number;
	downloadQueueScrollOffset: number;

	searchMode: boolean;
	searchBuffer: string;

	downloadLogBuffer: string;
	downloadLogOffsetFromBottom: number;

	constructor() {
		super();
		this.activeScreen = Screen.VIDEO_LIST;

		this.left = [];
		this.right = [];
		this.bottom = [];
		this.selectedIndex = 0;
		this.emittedNeedsData = false;
		this.scrollOffset = 0;

		this.downloadQueueTotal = 0;
		this.downloadQueueCompleted = 0;
		this.downloadQueueError = false;
		this.displayDownloadQueue = [];
		this.downloadQueueSelectedIndex = 0;
		this.downloadQueueScrollOffset = 0;

		this.searchMode = false;
		this.searchBuffer = "";

		this.downloadLogBuffer = "";
		this.downloadLogOffsetFromBottom = 0;
	}

	get maxDownloadLogOffset() {
		const height = process.stdout.rows ?? 24;
		const lines = this.downloadLogBuffer.split("\n").length;
		return lines - (height - 3 * MARGIN_VERTICAL - 1);
	}

	populateVideoList(data: Video[]) {
		const selectedVideoId = this.left[this.selectedIndex]?.videoId;

		let longestNameLength = 0;

		for (let i = 0; i < data.length; i++) {
			const thisItem = data[i];
			if (thisItem != undefined && thisItem.username.length > longestNameLength) {
				longestNameLength = thisItem.username.length;
			}
		}

		const titleShiftRight = Math.ceil((longestNameLength + 1) / 4) * 4;

		const regex = emojiRegex();

		this.left = data.map((v) => {
			let formattedUsername = `${v.username.startsWith("@") ? v.username.slice(1) : v.username}:`;
			while (formattedUsername.length < titleShiftRight) {
				formattedUsername = `${formattedUsername} `;
			}
			let title = v.title.replaceAll(regex, "").trim();
			if (title.length == 0) {
				title = "< Title contained exclusively emojis >";
			}
			return {
				// Might think of something better to put here
				content: `${formattedUsername}${title}`,
				videoId: v.videoId,
				bold: v.unread,
				dimmer: v.availability != "public" && v.availability != "unlisted"
			};
		});
		if (selectedVideoId != undefined) {
			const newSelectedIndex = this.left.findIndex(
				(i) => i.videoId == selectedVideoId
			);
			if (newSelectedIndex != -1) this.selectedIndex = newSelectedIndex;
		} else {
			// The video list has been cleared
			this.selectedIndex = 0;
		}
		if (this.selectedIndex >= this.left.length) {
			// selected index is now out of range
			this.selectedIndex = Math.max(this.left.length - 1, 0);
		}
		this.emittedNeedsData = false;
	}

	populateKeyLabels(keyLabels: string[]) {
		this.bottom = keyLabels;
	}

	populateVideoInformation(video: Video | null) {
		this.right = [];
		if (video == null) return;
		const videoTypeFormatting =
			video.type == "video"
				? "\u001B[37m"
				: video.type == "stream"
					? "\u001B[38;5;21m"
					: "\u001B[38;5;196m";
		this.right.push({
			content: video.title,
			formatting: [`\u001B[1m${videoTypeFormatting}`],
			center: true
		});
		this.right.push({
			content: `${video.displayName}\t${video.duration == null ? "Unknown Duration" : msToShort(video.duration * 1000)}`,
			formatting: ["\u001B[3;31m", "\u001B[33m"],
			justify: true
		});
		const mainTimestamp = video.releaseTimestampMS ?? video.timestampMS;
		const prettyMainTimestamp = timestampToRelativeString(mainTimestamp);
		const prettyUploadTimestamp = timestampToRelativeString(video.timestampMS);
		const showUploadTimestamp =
			video.releaseTimestampMS != null &&
			prettyMainTimestamp != prettyUploadTimestamp;
		this.right.push({
			content: `${video.type == "video" ? "Video" : video.type == "stream" ? "Stream" : "Short"}\t${prettyMainTimestamp}${showUploadTimestamp ? ` (Uploaded ${prettyUploadTimestamp})` : ""}`,
			formatting: [videoTypeFormatting, "\u001B[32m"],
			justify: true
		});
		this.right.push({
			content: video.platform,
			formatting: [],
			center: true
		});
		switch (video.sponsorBlockStatus) {
			case "sponsor": {
				this.right.push({
					content: "Full Video Sponsor",
					formatting: ["\u001B[38;5;46m"],
					center: true
				});
				break;
			}
			case "exclusive_access": {
				this.right.push({
					content: "Exclusive Access",
					formatting: ["\u001B[38;5;35m"],
					center: true
				});
				break;
			}
			case "selfpromo": {
				this.right.push({
					content: "Self Promotion",
					formatting: ["\u001B[38;5;220m"],
					center: true
				});
				break;
			}
		}
		if (video.isCurrentlyLive) {
			this.right.push({
				content: "Currently Live",
				formatting: ["\u001B[38;5;196m"],
				center: true
			});
		}
		if (video.availability != "public") {
			this.right.push({
				content: `${video.availability == "private" ? "Private Video" : video.availability == "premium_only" ? "Premium Required" : video.availability == "subscriber_only" ? "Channel Membership Required" : video.availability == "needs_auth" ? "Authentication Required" : video.availability == "unlisted" ? "Unlisted" : video.availability == "upcoming_stream" ? "Upcoming Stream" : video.availability == "processing" ? "Processing" : video.availability}`,
				formatting: ["\u001B[38;5;242m"],
				center: true
			});
		}
		this.right.push({
			content: "",
			formatting: []
		});
		this.right.push({
			content:
				video.description != null
					? `${video.title}\n\n${video.description}`
					: video.title,
			formatting: [],
			wrap: true
		});
	}

	get pageHeight() {
		const height = process.stdout.rows ?? 24;
		return height - MARGIN_VERTICAL * 3 - 3;
	}

	writeFrame() {
		let stdout = Display.clearScreenText;
		function write(str: string) {
			stdout = `${stdout}${str}`;
		}

		const width = process.stdout.columns ?? 80;
		const height = process.stdout.rows ?? 24;

		let screenScrollTop = 0;
		let screenScrollBottom = 0;
		const displayScrollQueue =
			this.activeScreen == Screen.DOWNLOAD_QUEUE
				? this.displayDownloadQueue
				: this.left;
		const maxScrollOffset =
			displayScrollQueue.length - height + MARGIN_VERTICAL * 3 + 2;

		function calculateScrollBounds(selectedIndex: number, scrollOffset: number) {
			screenScrollTop = selectedIndex - scrollOffset;
			screenScrollBottom = height - MARGIN_VERTICAL * 3 - 3 - screenScrollTop;
		}

		const selectedIndex =
			this.activeScreen == Screen.DOWNLOAD_QUEUE
				? this.downloadQueueSelectedIndex
				: this.selectedIndex;
		let scrollOffset =
			this.activeScreen == Screen.DOWNLOAD_QUEUE
				? this.downloadQueueScrollOffset
				: this.scrollOffset;

		const endlessScrollPossible = this.activeScreen == Screen.VIDEO_LIST;

		calculateScrollBounds(selectedIndex, scrollOffset);

		while (screenScrollTop < SCROLL_BUFFER && scrollOffset > 0) {
			scrollOffset--;
			calculateScrollBounds(selectedIndex, scrollOffset);
		}

		while (
			screenScrollBottom < SCROLL_BUFFER &&
			(endlessScrollPossible || scrollOffset < maxScrollOffset)
		) {
			scrollOffset++;
			calculateScrollBounds(selectedIndex, scrollOffset);
		}

		switch (this.activeScreen) {
			case Screen.VIDEO_LIST: {
				this.scrollOffset = scrollOffset;
				break;
			}
			case Screen.DOWNLOAD_QUEUE: {
				this.downloadQueueScrollOffset = scrollOffset;
				break;
			}
			default: {
				// Nothing atm
			}
		}

		let rightWrapIndex = 0;

		const splitDownloadLogBuffer = this.downloadLogBuffer
			.split("\n")
			.flatMap((l) => {
				const lines = [l];
				while (
					trueUnicodeWidth(lines[lines.length - 1]) >
					width - 2 * MARGIN_HORIZONTAL
				) {
					const line = lines[lines.length - 1];
					let splicedBeforeLength = line.length;
					while (
						trueUnicodeWidth(line.slice(0, splicedBeforeLength)) >
						width - 2 * MARGIN_HORIZONTAL
					) {
						splicedBeforeLength--;
					}
					const splicedBefore = line.slice(0, splicedBeforeLength);
					const splicedAfter = line.slice(splicedBeforeLength, line.length);
					lines[lines.length - 1] = splicedBefore;
					lines.push(splicedAfter);
				}
				return lines;
			});

		for (let row = 0; row < height; row++) {
			let col = 0;
			if (row == height - MARGIN_VERTICAL - 1) {
				// Download Queue Indicator
				for (; col < MARGIN_HORIZONTAL; col++) {
					write(" ");
				}
				let bottomContent = "";
				let bottomLength = 2;
				if (this.downloadQueueTotal == 0) {
					bottomContent = "[]";
				} else {
					const space = width - 2 * MARGIN_HORIZONTAL;
					// Use two-thirds of the space, rounded
					const toUse = Math.round((space * 2) / 3);
					while (bottomContent.length < toUse - 2) {
						bottomContent = `${bottomContent} `;
					}
					bottomLength = bottomContent.length + 2;
					const shareComplete =
						this.downloadQueueCompleted / this.downloadQueueTotal;
					const markDone = Math.round(shareComplete * bottomContent.length);
					const doneEscapeSequence = this.downloadQueueError
						? "\u001B[48;5;196m"
						: "\u001B[48;5;231m";
					if (markDone == 0) {
						bottomContent = `\u001B[48;5;16m${bottomContent}\u001B[0m`;
					} else if (shareComplete == 1) {
						bottomContent = `${doneEscapeSequence}${bottomContent}\u001B[0m`;
					} else {
						let done = "";
						let togo = "";
						while (done.length < markDone) {
							done = `${done} `;
						}
						while (done.length + togo.length < bottomContent.length) {
							togo = `${togo} `;
						}
						bottomContent = `${doneEscapeSequence}${done}\u001B[48;5;16m${togo}\u001B[0m`;
					}
					bottomContent = `[${bottomContent}]`;
				}
				const extra = width - 2 * MARGIN_HORIZONTAL - bottomLength;
				const padding = Math.floor(extra / 2);
				for (let i = 0; i < padding; i++) {
					write(" ");
					col++;
				}
				write(`${bottomContent}\n`);
			} else if (row == height - MARGIN_VERTICAL - 2) {
				// Bottom row
				for (; col < MARGIN_HORIZONTAL; col++) {
					write(" ");
				}
				let bottomContent = "";
				let tmpCol = col;
				if (this.searchMode) {
					bottomContent = `${this.searchBuffer}\u2588`;
					while (bottomContent.length + tmpCol > width - MARGIN_HORIZONTAL) {
						bottomContent = bottomContent.slice(1);
					}
					tmpCol += bottomContent.length;
				} else {
					for (let i = 0; i < this.bottom.length; i++) {
						let item = this.bottom[i];
						if (i > 0) item = ` ${item}`;
						if (
							item == undefined ||
							tmpCol + item.length > width - MARGIN_HORIZONTAL - 1
						)
							break;
						bottomContent = `${bottomContent}${item}`;
						tmpCol += item.length;
					}
				}
				bottomContent = bottomContent.trim();
				const extra = width - 2 * MARGIN_HORIZONTAL - bottomContent.length;
				const padding = Math.floor(extra / 2);
				for (let i = 0; i < padding; i++) {
					write(" ");
					col++;
				}
				write(`${bottomContent}\n`);
			} else if (
				row < MARGIN_VERTICAL ||
				(row > height - (2 * MARGIN_VERTICAL + 3) && row < height - 1)
			) {
				write("\n");
			} else if (row == height - 1) {
				// Last margin row; nothing needs printing here
			} else {
				// Content row
				for (; col < MARGIN_HORIZONTAL; col++) {
					write(" ");
				}
				switch (this.activeScreen) {
					case Screen.DOWNLOAD_QUEUE: {
						const index = row - MARGIN_VERTICAL + this.downloadQueueScrollOffset;
						const item = this.displayDownloadQueue[index];
						if (item == undefined) {
							write("\n");
							continue;
						}
						const selected =
							this.downloadQueueSelectedIndex == index && item != undefined;
						if (selected) {
							write("\u001B[1;97m>\u001B[0m \u001B[4m");
						} else {
							write("  ");
						}
						col += 2;
						let statusText = "";
						let statusFormatting = "";
						switch (item.status) {
							case "queue": {
								statusText = "";
								statusFormatting = "\u001B[38;5;249m";
								break;
							}
							case "progress": {
								statusText = "Working";
								statusFormatting = "\u001B[38;5;226m";
								break;
							}
							case "done": {
								statusText = "Success";
								statusFormatting = "\u001B[38;5;46m";
								break;
							}
							case "error": {
								statusText = "ERROR";
								statusFormatting = "\u001B[38;5;196m";
								break;
							}
							case "silenced": {
								statusText = "ERROR";
								statusFormatting = "\u001B[38;5;124m";
								break;
							}
						}
						while (statusText.length < 7) {
							statusText = `${statusText} `;
							if (statusText.length < 7) {
								statusText = ` ${statusText}`;
							}
						}
						statusText = `[${statusText}] `;
						write(statusFormatting);
						write(statusText);
						col += statusText.length;
						const space = width - MARGIN_HORIZONTAL - col - 2;
						// si tracks visual width, i tracks character in string
						let si = 0;
						for (let i = 0; i < space && si < space; i++) {
							const currentChar = item.title[i];
							if (
								currentChar != undefined &&
								unicodeWidth(currentChar) > 1 &&
								si == space - 2 &&
								unicodeWidth(item.title) > space
							) {
								write(" \u2026");
								si++;
								col++;
							} else if (si == space - 1 && unicodeWidth(item.title) > space) {
								write("\u2026");
							} else if (si == space - 1) {
								write(" \u001B[0m");
							} else {
								write(currentChar ?? " ");
								if (currentChar != undefined && unicodeWidth(currentChar) > 1) {
									const diff = unicodeWidth(currentChar) - 1;
									col += diff;
									si += diff;
								}
							}
							col++;
							si++;
						}
						write("\u001B[0m");
						if (selected) {
							write(" \u001B[1;97m<\u001B[0m");
						} else {
							write("  ");
						}
						col += 2;
						break;
					}
					case Screen.VIDEO_LIST: {
						// Left content
						const leftIndex = row - MARGIN_VERTICAL + this.scrollOffset;
						const leftItem: (typeof this.left)[0] | undefined = this.left[leftIndex];
						if (leftItem == undefined && !this.emittedNeedsData) {
							// Needs more data to fill the whole screen!
							this.emittedNeedsData = true;
							this.emit("needsData");
						}
						const selected = this.selectedIndex == leftIndex && leftItem != undefined;
						const leftSpace =
							Math.floor((width - 2 * MARGIN_HORIZONTAL) / 2) - GUTTER / 2 - 4;
						if (selected) {
							write("\u001B[1;97m>\u001B[0m \u001B[4m");
						} else {
							write("  ");
						}
						col += 2;
						if (leftItem?.dimmer) {
							if (leftItem?.bold) {
								write("\u001B[1;38;5;249m");
							} else {
								write("\u001B[38;5;246m");
							}
						} else {
							if (leftItem?.bold) {
								write("\u001B[1;97m");
							} else {
								write("\u001B[38;5;249m");
							}
						}
						// si tracks visual width, i tracks character in string
						let siLeft = 0;
						for (let i = 0; i < leftSpace && siLeft < leftSpace; i++) {
							const currentChar = leftItem?.content[i];
							if (
								leftItem != undefined &&
								currentChar != undefined &&
								unicodeWidth(currentChar) > 1 &&
								siLeft == leftSpace - 2 &&
								unicodeWidth(leftItem.content) > leftSpace
							) {
								write(" \u2026");
								siLeft++;
								col++;
							} else if (
								leftItem != undefined &&
								siLeft == leftSpace - 1 &&
								unicodeWidth(leftItem.content) > leftSpace
							) {
								write("\u2026");
							} else if (
								siLeft == leftSpace - 1 &&
								leftItem != undefined &&
								unicodeWidth(leftItem.content) < leftSpace
							) {
								write(" \u001B[0m");
							} else {
								write(currentChar ?? " ");
								if (currentChar != undefined && unicodeWidth(currentChar) > 1) {
									const diff = unicodeWidth(currentChar) - 1;
									col += diff;
									siLeft += diff;
								}
							}
							col++;
							siLeft++;
						}
						write("\u001B[0m");
						if (selected) {
							write(" \u001B[1;97m<\u001B[0m");
						} else {
							write("  ");
						}
						col += 2;

						// Gutter
						for (let i = 0; i < GUTTER; i++) {
							write(" ");
							col++;
						}

						// Right content
						let rightItem = this.right[row - MARGIN_VERTICAL];
						if (rightItem == undefined && this.right[this.right.length - 1]?.wrap) {
							rightItem = this.right[this.right.length - 1];
						}
						if (
							rightItem != undefined &&
							(!rightItem.wrap || rightWrapIndex < rightItem.content.length)
						) {
							const rightSpace =
								Math.floor((width - 2 * MARGIN_HORIZONTAL) / 2) - GUTTER / 2;
							if (rightItem.justify) {
								const formattingOne = rightItem.formatting?.[0];
								const formattingTwo = rightItem.formatting?.[1];
								if (formattingOne != undefined) {
									write(formattingOne);
								}
								for (let i = 0; i <= rightSpace; i++) {
									if (col >= width - MARGIN_HORIZONTAL) break;
									const currentChar = rightItem.content[i];
									if (currentChar == "\t") {
										write("\u001B[0m");
										const spaceRemaining = width - MARGIN_HORIZONTAL - col;
										const padding =
											spaceRemaining -
											unicodeWidth(rightItem.content.split("\t")[1] ?? "");
										if (padding > 0) {
											for (let j = 0; j < padding; j++) {
												write(" ");
												col++;
											}
										}
										if (formattingTwo != undefined) {
											write(formattingTwo);
										}
									} else {
										write(currentChar ?? " ");
										col++;
										if (currentChar != undefined && unicodeWidth(currentChar) > 1) {
											const diff = unicodeWidth(currentChar) - 1;
											col += diff;
											if (col == width - MARGIN_HORIZONTAL - 1) {
												break;
											}
										}
									}
								}
							} else {
								const formattingOne = rightItem.formatting?.[0];
								if (formattingOne != undefined) {
									write(formattingOne);
								}
								if (rightItem.center) {
									const padding = Math.floor(
										(rightSpace - unicodeWidth(rightItem.content)) / 2
									);
									for (let i = 0; i < padding; i++) {
										write(" ");
										col++;
									}
								}
								if (rightItem.wrap) {
									let newline = false;
									// si tracks visual width, i tracks character in string
									let si = 0;
									let finalI = 0;
									for (let i = 0; i <= rightSpace && si <= rightSpace; i++) {
										finalI = i;
										if (col >= width - MARGIN_HORIZONTAL) break;
										const char = rightItem.content[i + rightWrapIndex];
										if (char == "\r") {
											// Ignore spurious carriage-return characters.
											// This is the same behavior as on the youtube web interface.
											continue;
										}
										if (char == "\n") {
											newline = true;
											rightWrapIndex += i + 1;
											break;
										}
										write(char ?? " ");
										col++;
										si++;
										finalI++;
										if (char != undefined && unicodeWidth(char) > 1) {
											const diff = unicodeWidth(char) - 1;
											col += diff;
											si += diff;
											if (col == width - MARGIN_HORIZONTAL - 1) {
												break;
											}
										}
									}
									if (!newline) {
										rightWrapIndex += finalI;
									}
								} else {
									for (let i = 0; i <= rightSpace; i++) {
										if (col >= width - MARGIN_HORIZONTAL) break;
										const char = rightItem.content[i];
										if (char == "\n") {
											break;
										}
										write(char ?? " ");
										col++;
										if (char != undefined && unicodeWidth(char) > 1) {
											const diff = unicodeWidth(char) - 1;
											col += diff;
											if (col == width - MARGIN_HORIZONTAL - 1) {
												break;
											}
										}
									}
								}
							}
							write("\u001B[0m");
						}
						break;
					}
					case Screen.DOWNLOAD_LOGS: {
						const lineCount = height - 3 * MARGIN_VERTICAL - 2;
						const linesSelected = splitDownloadLogBuffer.slice(
							-1 - this.downloadLogOffsetFromBottom - lineCount,
							-1 - this.downloadLogOffsetFromBottom
						);
						const item = linesSelected[row - MARGIN_VERTICAL];
						const space = width - MARGIN_HORIZONTAL * 2;
						if (item != undefined) {
							let trimmedItem = item;
							let visualWidth = trueUnicodeWidth(trimmedItem);
							while (visualWidth > space) {
								trimmedItem = item.slice(0, trimmedItem.length - 1);
								visualWidth = trueUnicodeWidth(trimmedItem);
							}
							write(trimmedItem);
							col += visualWidth;
						}
						if (row == height - MARGIN_VERTICAL * 2 - 3) write("\u001B[0m");
						break;
					}
				}
				write("\n");
			}
		}
		process.stdout.write(stdout);
	}

	static get clearScreenText() {
		return "\u001B[2J\u001B[0;0f";
	}

	static enterAltScreen() {
		process.stdout.write("\u001B[?1049h");
	}

	static exitAltScreen() {
		process.stdout.write("\u001B[?1049l");
	}
}
