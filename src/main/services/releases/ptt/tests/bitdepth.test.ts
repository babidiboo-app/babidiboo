import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing bitdepth", () => {
    it("should detect bit depth correctly", () => {
        const releaseName = "Harry Potter and the Goblet of Fire (2005) Open Matte (1080p AMZN WEB-DL x265 HEVC 10bit AAC 5.1 MONOLITH)";

        expect(parse(releaseName)).toMatchObject({ bitdepth: 10 });
    });

    it("should detect bit depth correctly", () => {
        const releaseName = "The Beatles - Let It Be (2021 Mix) FLAC 96kHz 24Bits 1970-seedpool";

        expect(parse(releaseName)).toMatchObject({ bitdepth: 24 });
    });

    it("shouldn't detect when no bit depth", () => {
        const releaseName = "My Adventures with Superman - 1xAll - Complete (Season 720p .mkv WEB)";

        expect(parse(releaseName)).not.toHaveProperty('bitdepth');
    });
});
