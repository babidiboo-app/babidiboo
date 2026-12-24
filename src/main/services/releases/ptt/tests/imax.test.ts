import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing IMAX", () => {
    it("should detect IMAX", () => {
        expect(parse("Dune.Part.Two.2024.IMAX.2160p.WEB-DL.DDP5.1.HEVC-GRP")).toMatchObject({ title: "Dune Part Two", imax: true });
    });

    it("should not detect IMAX when the release is not flagged as such", () => {
        expect(parse("Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.HEVC-GRP")).not.toHaveProperty("imax");
    });
});
