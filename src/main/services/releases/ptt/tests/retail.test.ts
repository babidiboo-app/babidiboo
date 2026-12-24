import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing retail", () => {
    it("should detect if the release is retail", () => {
        const releaseName = "MONSTER HIGH: ELECTRIFIED (2017) Retail PAL DVD9 [EAGLE]";

        expect(parse(releaseName)).toMatchObject({ retail: true });
    });

    it("should not detect retail when the release is not flagged as such", () => {
        const releaseName = "Have I Got News For You S53E02 EXTENDED 720p HDTV x264-QPEL";

        expect(parse(releaseName)).not.toHaveProperty("retail");
    });
});
