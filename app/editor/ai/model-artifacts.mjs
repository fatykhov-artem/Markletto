// WebLLM v0.2.89. At each HF revision, bytes = indexed shards + tensor index +
// chat config + used tokenizer + model WASM (+ package manifest for Gemma).
// Columns: checkpoint, HF revision, bytes, shards, estimated VRAM MB,
// SHA-256 (config, WASM), optional WASM stem override.
export const artifacts = [
    ["Qwen3.5-0.8B", "0ec138972555613c1d7812a821778ad0398c8790", 444274431, 11, 1629.49, "Hqk8K4s5ajdUUW0MS29LaIHCkwyizGyyzwDlEea+hqk=", "OWI7sFWB4EYW3r/XYrjqDQ8tZBs6+orB35AqrA39sE4="],
    ["Qwen3.5-2B", "dd74e9c8a20c4546df85c844103bff87b6dcacad", 1079674223, 31, 2245.44, "Q1d7bemkxizw/pxe5XvFLrsvxIfGSiG/eNYkMRhrSwE=", "87PInFBA5gCYIyAwe/FUMdbbPytxnx1CJA34CKGAP9M="],
    ["Qwen3.5-4B", "44b42469f9e192814bfd90440e3b377d89ba7a13", 2387837141, 78, 3867.82, "uU1Tv95bSW2NliOb9GhOJLU5QgnlrvkSeGbvpFQ5VlE=", "Z4sN4KWEAwEQNtMuroLIuBoQqH9qu5Yi7pfbRd+WRks="],
    ["Qwen3.5-9B", "c7c5d3f5a81e37b8facbb72970940a1b131314a8", 5058793719, 127, 6433.01, "ermWxbWrIF7YJto8OUo3MRceMa4nfljW3DVbQn//+yY=", "olOXnD2OHs3YCJ0kCmDUpvUDqs0zYlAl/g+s3KIu15U="],
    ["Qwen3-0.6B", "8c14ce481d4c692769976ad52afea453a102df19", 353488002, 9, 1403.34, "GQpRxWuaB6jYchJm+ORZvNGxaJvN/ylHlc0r/6ID/y0=", "snd5f/8SQLqrpngre6Zxg0+GECK5KDyT/LS7fAbQNz0="],
    ["Qwen3-1.7B", "80b3abcec6c3b3f5355dc0cc99cc4fb578f192bc", 986150347, 30, 2036.66, "9ecmtQNj/6roPwY61A3bZzlOfaCQ0lHPVJpp1fiZ1Yo=", "Nj9Nu3ifBRjlIpXR9GhdLWH+rkrE4qapViHkrylFC9c="],
    ["Qwen3-4B", "a5c9fab855e3ccbdfed2e7e69683d75f30332161", 2281400242, 74, 3431.59, "lyasfbzZBHX4BFYEvghi7xtIN+QyxQBNoguKbjSDMNo=", "Kvw5ntAdiuZBvqwFKFZ8jOIujJxyA7oIJ8ROE8Yr6Zw="],
    ["Qwen3-8B", "b3d55c289eae58f77095f5b68c895eeea358ee09", 4626222291, 113, 5695.78, "l7y+KOBlgNQQ9dXaHAQ+wP0+9RPD2FP8IkIN24mmYJg=", "Oo1R3EMV8Fa2z/wbiCixpeE9Kf4JbaO/GQlqxjeYW4E="],
    ["Qwen2.5-0.5B-Instruct", "32ff081fe7e4dfe4ffb167b94c66fdf11e02b8ad", 290875248, 8, 944.62, "VDnAO99O58/g+Kl6ZYgBiwFE3BKAxxu66ihTzbq4dLk=", "KiA6qSgARP1LbSecLIvz7xHp5FBDW5c+9JTl1GHk8t0=", "Qwen2-0.5B-Instruct"],
    ["Qwen2.5-1.5B-Instruct", "9bd564b064631febf14deadcac492efb761d60c3", 881931140, 30, 1629.75, "faSVQhLT8hqRzD5pPRefYyE/1XNWeWhH9l1/lUeKH54=", "FV73NZyFn31kb0xa3FSNd5R12j4xlnAcep1LgoJ1Wag=", "Qwen2-1.5B-Instruct"],
    ["Qwen2.5-3B-Instruct", "7690aaaa46df36b1be0fe93b9c9abac0497eff6c", 1749827304, 62, 2504.76, "ysRYq+802EnVYJedSVWbttjzirfFZpOLoRfdLu2xKgI=", "EOqE35gjopJ7UsvfdSvWTapuHbPRYX6+eRvp3CgApx4="],
    ["Qwen2.5-7B-Instruct", "691c5f2512745eeae9607266e7df43e67339f403", 4297794110, 88, 5106.67, "WXABe7dNHttrXAFIE/DBcgM8mZtih1HEwi6PF/jMhMA=", "7x4D3gSqe9BIbum1OR2QIbDyMNemxO+Wps2CLuvs3Sg=", "Qwen2-7B-Instruct"],
    ["Qwen2-0.5B-Instruct", "a8a2fb7bc87fc8e76a4a489a15640b61c3d45ec7", 290871610, 8, 944.62, "F4735pWPSrRtKyQrDHAUx4WJLx69Qu4TNhM3pc0KASQ=", "KiA6qSgARP1LbSecLIvz7xHp5FBDW5c+9JTl1GHk8t0="],
    ["Qwen2-1.5B-Instruct", "edc705fc1ffe862bc41cc056cc0031895e26eeee", 881927502, 30, 1629.75, "uoAMN3pTG2ZuTbciybdXXISPfAUZ9OQFDLEt9m0Z1Lw=", "FV73NZyFn31kb0xa3FSNd5R12j4xlnAcep1LgoJ1Wag="],
    ["Qwen2-7B-Instruct", "a2492743a08e32b8ccbf2bb7e5fadc55d6c0cb86", 4297790468, 88, 5106.67, "B6a/ERJspQYePTbwX94lvlOhQAw7NfwAcRveQlUJPTo=", "7x4D3gSqe9BIbum1OR2QIbDyMNemxO+Wps2CLuvs3Sg="],
    ["Ministral-3-3B-Instruct-2512-BF16", "eebad8da4ac64947d8dc9507007fc0279bf52454", 1952503220, 63, 2863.69, "183aI4HvxSRvGsiInDLfSmjm/EVn3w60519fmfwCMaQ=", "7VXq7L2gMTU7c7Z0l1Rqrzo5Wljv1BrqI5hjTEUBuXU="],
    ["Ministral-3-3B-Reasoning-2512", "08bf9183a6aee4c993a13610fa9aaeee9661fd10", 1952501355, 63, 2863.69, "DAQi5jUOUwzjCsSfDIgHW6qZhg6kXEWBD/sHBFcqMg8=", "7VXq7L2gMTU7c7Z0l1Rqrzo5Wljv1BrqI5hjTEUBuXU="],
    ["DeepSeek-R1-Distill-Qwen-7B", "3c4aed9fb110ecfb100ee124b63754d5f492f4ab", 4297794067, 88, 5106.67, "3AM3Z2T6S99lsHcArWtFv5UAUtvYwoKY4X0eWru132M=", "7x4D3gSqe9BIbum1OR2QIbDyMNemxO+Wps2CLuvs3Sg=", "Qwen2-7B-Instruct"],
    ["DeepSeek-R1-Distill-Llama-8B", "4bbcbab737ac083dba451ea20ae85b527fa60a07", 4533745976, 108, 5001, "rkUfs64KAohdTwnE8QCgIVdnaB9/RA+epePLJJXyT3w=", "32/8D3wwPUmypCZFfxj4I2Mrn+LQFMdkym9+mka1vy4=", "Llama-3_1-8B-Instruct"],
    ["Phi-3.5-mini-instruct", "206a7da25b5efbef7b50502993367fcb05183a1d", 2157920293, 83, 3672.07, "kzcjPCZN4TBVviyuS+LjT2OHBkjB27op96BwjYvJxgs=", "XwgzxtFiQotnGlnORjhqXYTHJK+O5JZR6a8xo6jUZP0="],
    ["gemma-4-E2B-it", "633df598b7a473759367855273c63912c9e2bc9a", 2842444039, 84, 3387.37, "ffrJa4/Mq3SfiI/Oz5VA46E45sfnLfJiPfKAplplgCU=", "bpzc6CPKKHIYQUbJtlDw3PzT+xFNecLjSvpMIPc85NI="],
];
