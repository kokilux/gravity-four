/*
 * GRAVITY FOUR — 6x7 / 9x9 gravity-connect-four engine.
 * Pure C / WebAssembly, no network or external runtime required.
 * Colors: 0 = first/orange; 1 = second/cyan. Input: col * 10 + row,
 * where row zero is the bottom. The selected geometry sets height independently of width.
 *
 * Search: iterative-deepening negamax, alpha-beta/PVS, symmetric Zobrist TT,
 * exact immediate-threat/non-losing-move pruning, forced-block extensions,
 * move ordering (threats, history, killers), gravity-aware static evaluation.
 * No null-move or speculative late-move pruning: parity matters in this game.
 * A time-limited result is NOT a solution of any of these swap-rule games.
 */
#include <stdint.h>
#ifdef NATIVE
#include <time.h>
static double engine_now(void) {
    struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec * 1000.0 + (double)t.tv_nsec / 1000000.0;
}
static void report_progress(int depth, int score, int best, unsigned nodes, double elapsed) {
    (void)depth; (void)score; (void)best; (void)nodes; (void)elapsed;
}
#else
__attribute__((import_module("env"), import_name("now")))
extern double engine_now(void);
__attribute__((import_module("env"), import_name("progress")))
extern void report_progress(int depth, int score, int best, unsigned nodes, double elapsed);
#endif

typedef unsigned __int128 U128;
typedef uint64_t U64;
#define MAX_W 10
#define MAX_H 10
#define STRIDE 10
static int board_size = 9;
#define W board_size
#define H (board_size == 7 ? 6 : 9)
#define TT_BITS 19
#define TT_SIZE (1u << TT_BITS)
#define MATE 100000
#define INF 200000
#define MAX_PLY 112
#define PV_MAX 14
#define EXACT 0
#define LOWER 1
#define UPPER 2

typedef struct {
    U64 key;
    int32_t value;
    int16_t depth;
    int8_t best;
    uint8_t meta; /* top six bits: generation; low two: bound */
} TTEntry;
static TTEntry tt[TT_SIZE];
/* Separate proof cache: a failed forcing-only search is NOT a game loss. */
#define PROOF_SIZE (1u << 16)
typedef struct { U64 key; uint8_t depth, distance; int8_t best; uint8_t pad; } ProofEntry;
static ProofEntry proof_tt[PROOF_SIZE];
static unsigned proof_nodes;
static double proof_deadline;
static int proof_aborted;
static uint8_t input_board[100];
static uint8_t height[10];
static uint8_t line_counts[238][2];
static uint8_t cell_line_count[100];
static uint8_t cell_lines[100][16];
static int line_count;
static U128 bits[2], occupancy, board_mask, bottom_mask, cell_bit[100];
static U64 zobrist[100][2], turn_key[2], size_key[11], hash_value, mirror_hash;
static int position_score, piece_count, initialized;
static const int weights[5] = {0, 2, 15, 64, 12000};
static int center_weights[10], center_order[10];
static int history_score[2][10], killers[MAX_PLY][2];
static unsigned node_count;
static double started, deadline;
static int aborted, generation;
static int result_best, result_score, result_depth, result_reason, result_proven, result_certificate, result_forced;
static int decision_policy;
static double result_elapsed;
static int pv[PV_MAX], pv_length;
static int iteration_best;

static U64 rng_state = 0x7c43fd598a1b20d5ULL;
static U64 random64(void) {
    U64 x = rng_state;
    x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
    rng_state = x;
    return x * 0x2545f4914f6cdd1dULL;
}
/* Variable i128 shifts otherwise need compiler-rt on wasm32. */
static U128 bit_at(int n) {
    if (n < 64) return (U128)((U64)1 << n);
    return (U128)((U64)1 << (n - 64)) << 64;
}
static int bit_count(U128 x) {
    return __builtin_popcountll((U64)x) + __builtin_popcountll((U64)(x >> 64));
}
static int more_than_one(U128 x) { return x && (x & (x - 1)); }
static U128 playable(void) { return (occupancy + bottom_mask) & board_mask; }
static int has_four(U128 x) {
    U128 t = x & (x >> 1);
    if (t & (t >> 2)) return 1;
    t = x & (x >> 11);
    if (t & (t >> 22)) return 1;
    t = x & (x >> 10);
    if (t & (t >> 20)) return 1;
    t = x & (x >> 12);
    return !!(t & (t >> 24));
}
/* All empty squares which complete a four. Sentinel row prevents wrapping. */
static U128 winning_squares(U128 x, U128 occupied) {
    U128 r = (x << 1) & (x << 2) & (x << 3), p;
#define ADD_DIRECTION(D) \
    p = (x << (D)) & (x << (2 * (D))); \
    r |= p & (x << (3 * (D))); \
    r |= p & (x >> (D)); \
    p = (x >> (D)) & (x >> (2 * (D))); \
    r |= p & (x << (D)); \
    r |= p & (x >> (3 * (D)));
    ADD_DIRECTION(11)
    ADD_DIRECTION(10)
    ADD_DIRECTION(12)
#undef ADD_DIRECTION
    return r & board_mask & ~occupied;
}
static int line_value(int a, int b) {
    if (a && !b) return weights[a];
    if (b && !a) return -weights[b];
    return 0;
}
static void add_line(int c, int r, int dc, int dr) {
    int id = line_count++;
    for (int k = 0; k < 4; ++k) {
        int i = (c + k * dc) * STRIDE + r + k * dr;
        cell_lines[i][cell_line_count[i]++] = (uint8_t)id;
    }
}
static int center_distance(int c) {
    int d = 2 * c - (W - 1); return d < 0 ? -d : d;
}
static void configure_geometry(int size) {
    board_size = size; line_count = 0; board_mask = bottom_mask = 0;
    bits[0] = bits[1] = occupancy = 0;
    hash_value = mirror_hash = 0; position_score = piece_count = 0;
    for (int i = 0; i < 100; ++i) cell_line_count[i] = 0;
    for (int c = 0; c < MAX_W; ++c) { height[c] = 0; center_weights[c] = 0; center_order[c] = -1; }
    static const int curve[5] = {11, 8, 5, 3, 2};
    for (int c = 0; c < W; ++c) {
        bottom_mask |= bit_at(11 * c);
        center_weights[c] = curve[center_distance(c) / 2];
        center_order[c] = c;
        for (int r = 0; r < H; ++r) board_mask |= cell_bit[c * STRIDE + r];
    }
    for (int i = 1; i < W; ++i) {
        int c = center_order[i], j = i;
        while (j > 0 && center_distance(center_order[j - 1]) > center_distance(c)) {
            center_order[j] = center_order[j - 1]; --j;
        }
        center_order[j] = c;
    }
    for (int c = 0; c < W; ++c) for (int r = 0; r < H; ++r) {
        if (r <= H - 4) add_line(c, r, 0, 1);
        if (c <= W - 4) add_line(c, r, 1, 0);
        if (c <= W - 4 && r <= H - 4) add_line(c, r, 1, 1);
        if (c <= W - 4 && r >= 3) add_line(c, r, 1, -1);
    }
}
void initialize(void) {
    if (initialized) return;
    initialized = 1;
    for (int c = 0; c < MAX_W; ++c) for (int r = 0; r < MAX_H; ++r) {
        int i = c * STRIDE + r;
        cell_bit[i] = bit_at(11 * c + r);
        zobrist[i][0] = random64(); zobrist[i][1] = random64();
    }
    turn_key[0] = random64(); turn_key[1] = random64();
    for (int size = 0; size <= MAX_W; ++size) size_key[size] = random64();
    configure_geometry(9);
}
int set_size(int size) {
    initialize();
    if (size != 7 && size != 9) return 0;
    if (size != board_size) configure_geometry(size);
    return 1;
}
int get_size(void) { initialize(); return board_size; }
int get_window_count(void) { initialize(); return line_count; }
static void make_move(int c, int side) {
    int r = height[c]++, i = c * STRIDE + r;
    U128 b = cell_bit[i];
    bits[side] |= b; occupancy |= b;
    hash_value ^= zobrist[i][side];
    mirror_hash ^= zobrist[(W - 1 - c) * STRIDE + r][side];
    position_score += side == 0 ? center_weights[c] : -center_weights[c];
    for (int k = 0; k < cell_line_count[i]; ++k) {
        int id = cell_lines[i][k];
        position_score -= line_value(line_counts[id][0], line_counts[id][1]);
        ++line_counts[id][side];
        position_score += line_value(line_counts[id][0], line_counts[id][1]);
    }
    ++piece_count;
}
static void unmake_move(int c, int side) {
    int r = --height[c], i = c * STRIDE + r;
    U128 b = cell_bit[i];
    bits[side] ^= b; occupancy ^= b;
    hash_value ^= zobrist[i][side];
    mirror_hash ^= zobrist[(W - 1 - c) * STRIDE + r][side];
    position_score -= side == 0 ? center_weights[c] : -center_weights[c];
    for (int k = 0; k < cell_line_count[i]; ++k) {
        int id = cell_lines[i][k];
        position_score -= line_value(line_counts[id][0], line_counts[id][1]);
        --line_counts[id][side];
        position_score += line_value(line_counts[id][0], line_counts[id][1]);
    }
    --piece_count;
}
static int load_position(void) {
    initialize();
    for (int c = 0; c < MAX_W; ++c) for (int r = 0; r < MAX_H; ++r)
        if ((c >= W || r >= H) && input_board[c * STRIDE + r]) return 0;
    for (int c = 0; c < MAX_W; ++c) height[c] = 0;
    for (int l = 0; l < line_count; ++l) line_counts[l][0] = line_counts[l][1] = 0;
    bits[0] = bits[1] = occupancy = 0;
    hash_value = mirror_hash = 0; position_score = piece_count = 0;
    for (int c = 0; c < W; ++c) {
        int empty_seen = 0;
        for (int r = 0; r < H; ++r) {
            int v = input_board[c * STRIDE + r];
            if (!v) empty_seen = 1;
            else {
                if (empty_seen || v > 2) return 0;
                make_move(c, v - 1);
            }
        }
    }
    return 1;
}
static U64 canonical_key(int side, int *mirrored) {
    U64 a = hash_value ^ turn_key[side] ^ size_key[W], b = mirror_hash ^ turn_key[side] ^ size_key[W];
    *mirrored = b < a;
    return b < a ? b : a;
}
static int encode_value(int v, int ply) {
    if (v > MATE - MAX_PLY) return v + ply;
    if (v < -MATE + MAX_PLY) return v - ply;
    return v;
}
static int decode_value(int v, int ply) {
    if (v > MATE - MAX_PLY) return v - ply;
    if (v < -MATE + MAX_PLY) return v + ply;
    return v;
}
static void store_tt(U64 key, int mirrored, int depth, int value, int flag, int best, int ply) {
    TTEntry *e = &tt[key & (TT_SIZE - 1)];
    if (e->key != key && (e->meta >> 2) == generation && e->depth > depth) return;
    e->key = key; e->depth = (int16_t)depth;
    e->value = encode_value(value, ply);
    e->best = (int8_t)(best >= 0 && mirrored ? W - 1 - best : best);
    e->meta = (uint8_t)((generation << 2) | flag);
}
static int threat_value(U128 threats, int side) {
    static const int support[10] = {220, 112, 66, 42, 28, 20, 14, 10, 7, 5};
    int sum = 0;
    U64 lo = (U64)threats, hi = (U64)(threats >> 64);
    for (int c = 0; c < W; ++c) {
        int shift = 11 * c;
        U64 t;
        if (shift >= 64) t = hi >> (shift - 64);
        else {
            t = lo >> shift;
            if (shift > 54) t |= hi << (64 - shift);
        }
        unsigned local = (unsigned)t & 1023u;
        while (local) {
            int r = __builtin_ctz(local);
            local &= local - 1;
            int gap = r - height[c];
            if (gap >= 0 && gap < 10) {
                sum += support[gap];
                /* Small parity term only; not used as a proof or pruning rule. */
                if (!(H & 1) && (r & 1) == side) sum += 9;
                if (r < H - 1 && (t & ((U64)1 << (r + 1)))) sum += 65;
            }
        }
    }
    return sum;
}
static int evaluate(int side, U128 own_threats, U128 other_threats) {
    int v = side == 0 ? position_score : -position_score;
    v += threat_value(own_threats, side) - threat_value(other_threats, side ^ 1);
    if (v > 12000) v = 12000;
    if (v < -12000) v = -12000;
    return v + 5; /* modest initiative bonus, never a mate value */
}
typedef struct { int col, value; } OrderedMove;
static int move_list(U128 allowed, int side, int ply, int tt_best, OrderedMove *list) {
    U128 poss = playable();
    int n = 0;
    for (int j = 0; j < W; ++j) {
        int c = center_order[j];
        if (height[c] >= H) continue;
        int i = c * STRIDE + height[c];
        U128 b = cell_bit[i];
        if (!(allowed & b)) continue;
        U128 threats = winning_squares(bits[side] | b, occupancy | b);
        U128 next_poss = (poss ^ b) | ((b << 1) & board_mask);
        int delta = side == 0 ? center_weights[c] : -center_weights[c];
        for (int k = 0; k < cell_line_count[i]; ++k) {
            int id = cell_lines[i][k], a = line_counts[id][0], d = line_counts[id][1];
            int old = line_value(a, d);
            if (side == 0) ++a; else ++d;
            delta += line_value(a, d) - old;
        }
        if (side) delta = -delta;
        int value = delta * 6 + center_weights[c] * 15 + history_score[side][c];
        value += bit_count(threats & next_poss) * 6000 + bit_count(threats) * 90;
        if (ply < MAX_PLY) {
            if (c == killers[ply][0]) value += 1600;
            else if (c == killers[ply][1]) value += 900;
        }
        if (c == tt_best) value += 1000000;
        int at = n++;
        while (at > 0 && list[at - 1].value < value) { list[at] = list[at - 1]; --at; }
        list[at].col = c; list[at].value = value;
    }
    return n;
}
static int negamax(int depth, int alpha, int beta, int side, int ply) {
    ++node_count;
    if ((node_count & 2047u) == 0 && engine_now() >= deadline) aborted = 1;
    if (aborted) return 0;
    if (has_four(bits[side ^ 1])) return -MATE + ply;
    U128 poss = playable();
    if (!poss) return 0;
    U128 own = winning_squares(bits[side], occupancy);
    if (own & poss) return MATE - ply - 1;
    U128 enemy = winning_squares(bits[side ^ 1], occupancy);
    U128 forced = poss & enemy;
    if (more_than_one(forced)) return -MATE + ply + 2;
    if (forced) poss = forced;
    /* A move immediately underneath an enemy winning square loses next ply. */
    poss &= ~(enemy >> 1);
    if (!poss) return -MATE + ply + 2;
    if (piece_count == W * H - 1) return 0;
    if (depth <= 0 && forced) depth = 1; /* exact forced-block quiescence */
    if (ply >= MAX_PLY - 2) return evaluate(side, own, enemy);
    int mirrored, tt_best = -1;
    U64 key = canonical_key(side, &mirrored);
    TTEntry *e = &tt[key & (TT_SIZE - 1)];
    if (e->key == key) {
        tt_best = mirrored && e->best >= 0 ? W - 1 - e->best : e->best;
        if (e->depth >= depth && depth > 0) {
            int v = decode_value(e->value, ply), flag = e->meta & 3;
            if (flag == EXACT) return v;
            if (flag == LOWER && v > alpha) alpha = v;
            if (flag == UPPER && v < beta) beta = v;
            if (alpha >= beta) return v;
        }
    }
    if (depth <= 0) return evaluate(side, own, enemy);
    int initial_alpha = alpha, initial_beta = beta;
    OrderedMove list[10];
    int n = move_list(poss, side, ply, tt_best, list), best = -INF, best_col = list[0].col;
    for (int k = 0; k < n; ++k) {
        int c = list[k].col, v;
        make_move(c, side);
        if (k == 0) v = -negamax(depth - 1, -beta, -alpha, side ^ 1, ply + 1);
        else {
            v = -negamax(depth - 1, -alpha - 1, -alpha, side ^ 1, ply + 1);
            if (!aborted && v > alpha && v < beta)
                v = -negamax(depth - 1, -beta, -alpha, side ^ 1, ply + 1);
        }
        unmake_move(c, side);
        if (aborted) return 0;
        if (v > best) { best = v; best_col = c; }
        if (v > alpha) alpha = v;
        if (alpha >= beta) {
            if (!forced && ply < MAX_PLY) {
                if (killers[ply][0] != c) { killers[ply][1] = killers[ply][0]; killers[ply][0] = c; }
                history_score[side][c] += depth * depth;
                if (history_score[side][c] > 8000)
                    for (int s = 0; s < 2; ++s) for (int j = 0; j < W; ++j) history_score[s][j] >>= 1;
            }
            break;
        }
    }
    int flag = best <= initial_alpha ? UPPER : best >= initial_beta ? LOWER : EXACT;
    store_tt(key, mirrored, depth, best, flag, best_col, ply);
    return best;
}
static int first_column(U128 mask) {
    for (int j = 0; j < W; ++j) {
        int c = center_order[j];
        if (height[c] < H && (mask & cell_bit[c * STRIDE + height[c]])) return c;
    }
    return -1;
}
/* A sound, restricted threat-space win finder. Attack moves must create an
 * immediate winning square. Every non-blocking defender move loses next ply;
 * any immediate defender win refutes the line. Failure is merely UNKNOWN.
 * This reads long forcing chains without expanding every quiet move. */
static int forcing_win(int side, int limit, int *root_best) {
    ++proof_nodes;
    if ((proof_nodes & 63u) == 0 && engine_now() >= proof_deadline) proof_aborted = 1;
    if (proof_aborted || limit <= 0) return 0;
    U128 poss = playable(), own = winning_squares(bits[side], occupancy);
    if (own & poss) { if (root_best) *root_best = first_column(own & poss); return 1; }
    if (limit < 3 || bit_count(bits[side]) < 2) return 0;
    U128 enemy = winning_squares(bits[side ^ 1], occupancy), forced = enemy & poss;
    if (more_than_one(forced)) return 0;
    U128 allowed = (forced ? forced : poss) & ~(enemy >> 1);
    if (!allowed) return 0;
    int mirrored; U64 key = canonical_key(side, &mirrored);
    ProofEntry *e = &proof_tt[key & (PROOF_SIZE - 1)];
    int hit = e->depth && e->key == key;
    if (hit) {
        if (e->distance && e->distance <= limit) {
            if (root_best) *root_best = mirrored ? W - 1 - e->best : e->best;
            return e->distance;
        }
        if (!e->distance && e->depth >= limit) return 0;
    }
    int distance = 0, best = -1;
    for (int j = 0; j < W; ++j) {
        int c = center_order[j];
        if (height[c] >= H || !(allowed & cell_bit[c * STRIDE + height[c]])) continue;
        make_move(c, side);
        U128 next = playable(), threats = winning_squares(bits[side], occupancy) & next;
        int d = 0;
        if (!(winning_squares(bits[side ^ 1], occupancy) & next)) {
            if (more_than_one(threats)) d = 3;
            else if (threats) {
                int block = first_column(threats);
                make_move(block, side ^ 1);
                int child = forcing_win(side, limit - 2, (int *)0);
                unmake_move(block, side ^ 1);
                if (child) d = child + 2;
            }
        }
        unmake_move(c, side);
        if (proof_aborted) return 0;
        if (d) { distance = d; best = c; break; }
    }
    /* Recursion may replace this direct-mapped slot. Recheck before preserving
     * an already-known longer win / deeper forcing-search failure. */
    if (!(e->key == key && e->depth && !distance &&
          (e->distance || e->depth > limit))) {
        e->key = key; e->depth = (uint8_t)limit; e->distance = (uint8_t)distance;
        e->best = (int8_t)(best >= 0 && mirrored ? W - 1 - best : best);
    }
    if (root_best && distance) *root_best = best;
    return distance;
}
static int root_search(int depth, int alpha, int beta, int side, U128 allowed) {
    int mirrored, tt_best = result_best;
    U64 key = canonical_key(side, &mirrored);
    TTEntry *e = &tt[key & (TT_SIZE - 1)];
    if (e->key == key && e->best >= 0) tt_best = mirrored ? W - 1 - e->best : e->best;
    OrderedMove list[10];
    int n = move_list(allowed, side, 0, tt_best, list);
    int best = -INF, best_col = list[0].col, initial_alpha = alpha, initial_beta = beta;
    for (int k = 0; k < n; ++k) {
        if (engine_now() >= deadline && result_depth > 0) { aborted = 1; break; }
        int c = list[k].col, v;
        make_move(c, side);
        if (k == 0) v = -negamax(depth - 1, -beta, -alpha, side ^ 1, 1);
        else {
            v = -negamax(depth - 1, -alpha - 1, -alpha, side ^ 1, 1);
            if (!aborted && v > alpha && v < beta)
                v = -negamax(depth - 1, -beta, -alpha, side ^ 1, 1);
        }
        unmake_move(c, side);
        if (aborted) return 0;
        if (v > best) { best = v; best_col = c; }
        if (v > alpha) alpha = v;
        /* A positive mate score is a proved winning strategy. Do not compare
         * other root moves or repeat aspiration search to find a shorter win. */
        if (best > MATE - MAX_PLY) {
            iteration_best = best_col;
            store_tt(key, mirrored, depth, best, LOWER, best_col, 0);
            return best;
        }
        if (alpha >= beta) break;
    }
    if (aborted) return 0;
    iteration_best = best_col;
    int flag = best <= initial_alpha ? UPPER : best >= initial_beta ? LOWER : EXACT;
    store_tt(key, mirrored, depth, best, flag, best_col, 0);
    return best;
}
static void construct_pv(int side) {
    int played[PV_MAX], sides[PV_MAX], c = result_best;
    pv_length = 0;
    int max_len = result_depth + 4;
    if (max_len > PV_MAX) max_len = PV_MAX;
    while (pv_length < max_len && c >= 0 && c < W && height[c] < H) {
        if (has_four(bits[0]) || has_four(bits[1])) break;
        int k = pv_length;
        pv[k] = c; played[k] = c; sides[k] = side;
        make_move(c, side); ++pv_length; side ^= 1;
        int mirrored;
        U64 key = canonical_key(side, &mirrored);
        TTEntry *e = &tt[key & (TT_SIZE - 1)];
        if (e->key != key || e->best < 0) break;
        c = mirrored ? W - 1 - e->best : e->best;
    }
    for (int k = pv_length - 1; k >= 0; --k) unmake_move(played[k], sides[k]);
}
static void publish(void) {
    result_elapsed = engine_now() - started;
    report_progress(result_depth, result_score, result_best, node_count + proof_nodes, result_elapsed);
}
int search(int side, int budget_ms, int max_depth) {
    started = engine_now();
    if (budget_ms < 20) budget_ms = 20;
    deadline = started + budget_ms;
    node_count = proof_nodes = 0; aborted = proof_aborted = 0; pv_length = 0;
    result_best = -1; result_score = 0; result_depth = result_reason = result_proven = result_certificate = result_forced = 0;
    generation = (generation + 1) & 63;
    if (side < 0 || side > 1 || !load_position()) { result_reason = -1; publish(); return -1; }
    for (int p = 0; p < MAX_PLY; ++p) killers[p][0] = killers[p][1] = -1;
    for (int s = 0; s < 2; ++s) for (int c = 0; c < W; ++c) history_score[s][c] >>= 1;
    if (has_four(bits[0]) || has_four(bits[1])) { result_reason = -2; publish(); return -1; }
    U128 poss = playable();
    if (!poss) { result_proven = 1; publish(); return -1; }
    U128 own = winning_squares(bits[side], occupancy), enemy = winning_squares(bits[side ^ 1], occupancy);
    result_best = first_column(poss);
    if (own & poss) {
        result_best = first_column(own & poss); result_score = MATE - 1;
        result_depth = result_proven = 1; result_reason = 1; node_count = 1;
        pv[0] = result_best; pv_length = 1; publish(); return result_best;
    }
    U128 forced = poss & enemy, allowed = poss;
    if (forced && !more_than_one(forced)) { allowed = forced; result_reason = 2; }
    allowed &= ~(enemy >> 1);
    if (more_than_one(forced) || !allowed) {
        result_best = first_column(forced ? forced : poss);
        result_score = -MATE + 2; result_depth = 2; result_proven = 1; result_reason = 3;
        node_count = 1; pv[0] = result_best; pv_length = 1; publish(); return result_best;
    }
    /* Unique non-losing root move: all other legal columns allow an enemy
     * immediate four. This is a necessary defense, NOT a whole-game win. */
    if (decision_policy && allowed && !more_than_one(allowed)) {
        result_best = first_column(allowed); result_score = 0;
        result_depth = 2; result_reason = forced ? 2 : 6; result_forced = 1;
        node_count = 1; pv[0] = result_best; pv_length = 1;
        publish(); return result_best;
    }
    /* Root attack certificates, then reject moves with a certified opponent
     * forcing win. Unsolved candidates are never pruned. */
    double tactical_budget = budget_ms * 0.15;
    if (tactical_budget > 1000.0) tactical_budget = 1000.0;
    proof_deadline = started + tactical_budget;
    for (int limit = 3; limit <= 17 && engine_now() < proof_deadline; limit += 2) {
        int best = -1, distance = forcing_win(side, limit, &best);
        if (proof_aborted) break;
        if (distance) {
            result_best = best; result_score = MATE - distance;
            result_depth = distance; result_reason = 5; result_proven = 1; result_certificate = 1;
            int mirrored; U64 key = canonical_key(side, &mirrored);
            store_tt(key, mirrored, W * H - piece_count, result_score, LOWER, best, 0);
            construct_pv(side); publish(); return best;
        }
    }
    U128 rejected = 0; int delay_col = -1, delay_distance = 0;
    if (!proof_aborted) for (int j = 0; j < W && engine_now() < proof_deadline; ++j) {
        int c = center_order[j];
        if (height[c] >= H) continue;
        U128 b = cell_bit[c * STRIDE + height[c]];
        if (!(allowed & b)) continue;
        make_move(c, side);
        int distance = forcing_win(side ^ 1, 13, (int *)0);
        unmake_move(c, side);
        if (proof_aborted) break;
        if (distance) {
            rejected |= b;
            if (distance + 1 > delay_distance) { delay_col = c; delay_distance = distance + 1; }
        }
    }
    if (rejected && !(allowed & ~rejected)) {
        result_best = delay_col; result_score = -MATE + delay_distance;
        result_depth = delay_distance; result_reason = 3; result_proven = 1; result_certificate = 2;
        pv[0] = delay_col; pv_length = 1; publish(); return delay_col;
    }
    allowed &= ~rejected;
    if (decision_policy && rejected && allowed && !more_than_one(allowed)) {
        result_best = first_column(allowed); result_score = 0;
        result_depth = 0; result_reason = 6; result_forced = 2;
        pv[0] = result_best; pv_length = 1;
        publish(); return result_best;
    }
    result_best = first_column(allowed);
    result_score = evaluate(side, own, enemy);
    int remaining = W * H - piece_count;
    if (max_depth <= 0 || max_depth > remaining) max_depth = remaining;
    int last_score = result_score;
    for (int depth = 1; depth <= max_depth; ++depth) {
        if (result_depth && engine_now() >= deadline) break;
        int alpha = -INF, beta = INF;
        if (depth >= 4 && last_score < MATE - MAX_PLY && last_score > -MATE + MAX_PLY) {
            alpha = last_score - 90; beta = last_score + 90;
        }
        int v = root_search(depth, alpha, beta, side, allowed);
        if (aborted) break;
        if ((v <= alpha || v >= beta) && v <= MATE - MAX_PLY) {
            v = root_search(depth, -INF, INF, side, allowed);
            if (aborted) break;
        }
        result_best = iteration_best; result_score = last_score = v; result_depth = depth;
        result_proven = (v > MATE - MAX_PLY || v < -MATE + MAX_PLY || depth == remaining);
        if (v > MATE - MAX_PLY) result_reason = 5;
        construct_pv(side); publish();
        if (result_proven) break;
    }
    result_elapsed = engine_now() - started;
    return result_best;
}

/* Small, stable integer-only ABI for the worker. */
uintptr_t get_input_pointer(void) { return (uintptr_t)input_board; }
uintptr_t get_pv_pointer(void) { return (uintptr_t)pv; }
int get_pv_length(void) { return pv_length; }
int get_best(void) { return result_best; }
int get_score(void) { return result_score; }
int get_depth(void) { return result_depth; }
int get_reason(void) { return result_reason; }
int get_proven(void) { return result_proven; }
unsigned get_nodes(void) { return node_count + proof_nodes; }
unsigned get_proof_nodes(void) { return proof_nodes; }
double get_elapsed(void) { return result_elapsed; }

int get_certificate(void) { return result_certificate; }

void set_decision_policy(int enabled) { decision_policy = !!enabled; }
int get_forced_move(void) { return result_forced; }
