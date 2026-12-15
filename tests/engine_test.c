#define NATIVE
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../src/engine.c"

static void empty(void) {memset(input_board,0,100);assert(load_position());}
static void put(int c,int side) {int r=0;while(r<H&&input_board[c*10+r])r++;assert(r<H);input_board[c*10+r]=(uint8_t)side;}
static int brute_four(uint8_t *b,int side) {
    const int dirs[4][2]={{1,0},{0,1},{1,1},{1,-1}};
    for(int c=0;c<W;c++)for(int r=0;r<H;r++)for(int d=0;d<4;d++) {
        int ok=1;
        for(int k=0;k<4;k++){int x=c+k*dirs[d][0],y=r+k*dirs[d][1];if(x<0||x>=W||y<0||y>=H||b[x*10+y]!=side){ok=0;break;}}
        if(ok)return 1;
    }
    return 0;
}
static void test_random_bitboards(void) {
    srand(7194);
    for(int trial=0;trial<400;trial++) {
        empty();int side=1;
        for(int m=0;m<W*H;m++) {
            int legal[10],n=0;for(int c=0;c<W;c++)if(height[c]<H)legal[n++]=c;
            if(!n)break;
            int c=legal[rand()%n],r=height[c];input_board[c*10+r]=(uint8_t)side;make_move(c,side-1);
            for(int s=1;s<=2;s++)assert(has_four(bits[s-1])==brute_four(input_board,s));
            if(has_four(bits[side-1]))break;
            assert(load_position());
            U128 p=playable();
            for(int s=1;s<=2;s++) {
                U128 wins=winning_squares(bits[s-1],occupancy);
                for(int x=0;x<W;x++)if(height[x]<H) {
                    int y=height[x];input_board[x*10+y]=(uint8_t)s;
                    int expected=brute_four(input_board,s);input_board[x*10+y]=0;
                    assert(!!(wins&cell_bit[x*10+y])==expected);
                }
                /* Exact soundness of the non-losing move pruning formula. */
                U128 enemy=winning_squares(bits[2-s],occupancy), forced=p&enemy;
                U128 safe=more_than_one(forced)?0:(forced?forced:p)&~(enemy>>1);
                if(!(wins&p))for(int x=0;x<W;x++)if(height[x]<H) {
                    U128 b=cell_bit[x*10+height[x]];
                    make_move(x,s-1);
                    int loses=!!(winning_squares(bits[2-s],occupancy)&playable());
                    unmake_move(x,s-1);
                    assert(!!(safe&b)==!loses);
                }
            }
            side=3-side;
        }
    }
}
static void test_tactics(void) {
    empty();put(4,1);put(4,1);put(4,1);
    assert(search(0,100,10)==4);assert(get_score()==MATE-1);assert(get_reason()==1);
    empty();put(6,2);put(6,2);put(6,2);
    assert(search(0,100,7)==6);assert(get_reason()==2);
    empty();put(3,2);put(4,2);put(5,2);
    assert(search(0,100,8)>=0);assert(get_score()==-MATE+2);assert(get_proven());
    empty();put(0,1);put(0,2);put(1,2);put(1,2);put(2,1);put(2,2);
    assert(search(0,100,5)!=3); /* must not support enemy's row-one threat */
    empty();put(2,1);put(3,1);
    int c=search(0,100,7);assert(c==1||c==4);assert(get_score()==MATE-3);assert(get_proven());
    empty();put(W-1,2);put(W-1,2);put(W-1,2);
    assert(search(1,100,7)==W-1); /* high 64-bit half and right boundary */
    /* Full draw: (r + 2*c) mod 4 has runs of at most two in every direction. */
    empty();for(int c=0;c<W;c++)for(int r=0;r<H;r++)input_board[c*10+r]=((r+2*c)%4<2)?1:2;
    assert(load_position());assert(!has_four(bits[0])&&!has_four(bits[1]));
    assert(search(0,100,10)==-1);assert(get_score()==0&&get_proven());
    /* Invalid gravity / out-of-range colors are explicitly rejected. */
    empty();input_board[1]=1;assert(search(0,100,8)==-1&&get_reason()==-1);
    empty();input_board[0]=3;assert(search(0,100,8)==-1&&get_reason()==-1);
}
static void test_reversibility(void) {
    empty();const int cols[]={4,4,5,6,1,W-1,0,4,5,W-2,W-2,W-3};
    for(int k=0;k<12;k++)make_move(cols[k],k%2);
    U64 h1=hash_value,h2=mirror_hash;int val=position_score;
    for(int k=11;k>=0;k--)unmake_move(cols[k],k%2);
    assert(piece_count==0&&!occupancy&&!hash_value&&!mirror_hash&&!position_score);
    for(int k=0;k<12;k++)make_move(cols[k],k%2);
    assert(hash_value==h1&&mirror_hash==h2&&position_score==val);
    for(int k=11;k>=0;k--)unmake_move(cols[k],k%2);
}
static int reference_endgame(int side,int ply,int alpha,int beta) {
    if(brute_four(input_board,3-side))return -MATE+ply;
    int best=-INF,moved=0;
    for(int c=0;c<W;c++)if(height[c]<H) {
        moved=1;int r=height[c];input_board[c*10+r]=(uint8_t)side;make_move(c,side-1);
        int score=-reference_endgame(3-side,ply+1,-beta,-alpha);
        unmake_move(c,side-1);input_board[c*10+r]=0;
        if(score>best)best=score;if(score>alpha)alpha=score;if(alpha>=beta)break;
    }
    return moved?best:0;
}
static int sign_of(int v){return (v>0)-(v<0);}
static void test_exact_endgames(void) {
    for(int trial=0;trial<80;trial++) {
        empty();
        for(int c=0;c<W;c++)for(int r=0;r<H;r++)
            input_board[c*10+r]=((r+2*c+trial)%4<2)?1:2;
        assert(load_position());
        int empties=4+trial%5;
        for(int k=0;k<empties;k++) {
            int c;do{c=rand()%W;}while(!height[c]);
            int r=height[c]-1,side=input_board[c*10+r]-1;
            unmake_move(c,side);input_board[c*10+r]=0;
        }
        int side=1+trial%2,expected=reference_endgame(side,0,-INF,INF);
        int col=search(side-1,1000,100);
        assert(get_proven());assert(sign_of(get_score())==sign_of(expected));
        assert(col>=0&&col<W&&height[col]<H);
        int r=height[col];input_board[col*10+r]=(uint8_t)side;make_move(col,side-1);
        int chosen=-reference_endgame(3-side,1,-INF,INF);
        unmake_move(col,side-1);input_board[col*10+r]=0;
        assert(sign_of(chosen)==sign_of(expected));
    }
}
static void test_geometry_isolation(void) {
    U64 keys[2];int sizes[2]={7,9};
    for(int k=0;k<2;k++) {
        assert(set_size(sizes[k]));empty();int mirrored;
        keys[k]=canonical_key(0,&mirrored);
        assert(get_size()==sizes[k]);
        assert(get_window_count()==W*(H-3)+H*(W-3)+2*(W-3)*(H-3));
        assert(bit_count(board_mask)==W*H);assert(bit_count(bottom_mask)==W);
        for(int i=0;i<100;i++)assert(cell_line_count[i]<=16);
        /* Same threat, reflected through the current board's center. */
        put(2,1);put(3,1);int col=search(0,100,8);
        assert(col==1||col==4);int expected=W-1-col;
        uint8_t mirrored_board[100]={0};
        for(int c=0;c<W;c++)for(int r=0;r<H;r++)mirrored_board[(W-1-c)*10+r]=input_board[c*10+r];
        memcpy(input_board,mirrored_board,100);
        assert(search(0,100,8)==expected);assert(get_score()==MATE-3);
        if(W<10) {
            empty();input_board[W*10]=1;assert(search(0,100,8)==-1&&get_reason()==-1);
            empty();input_board[H]=1;assert(search(0,100,8)==-1&&get_reason()==-1);
        }
        /* A full column must not become legal via the fixed sentinel stride. */
        empty();for(int r=0;r<H;r++)input_board[r]=r%2+1;
        assert(search(0,100,8)>0);
    }
    assert(keys[0]!=keys[1]);
    assert(!set_size(8)&&get_size()==9);
}
int main(void) {
    initialize();test_geometry_isolation();
    int sizes[2]={7,9},windows[2]={69,180};
    for(int k=0;k<2;k++) {
        assert(set_size(sizes[k]));assert(line_count==windows[k]);
        test_reversibility();test_random_bitboards();test_tactics();test_exact_endgames();
        printf("PASS: %dx%d — %d windows; 400 random games; 80 exact endgames; win/block/fork, boundaries, draw, hashing and invalid input.\n",W,H,line_count);
    }
    empty();put(4,1);put(5,2);put(6,1);
    int best=search(1,1000,50);
    printf("Native benchmark: best=%d depth=%d nodes=%u time=%.1fms score=%d\n",best+1,get_depth(),get_nodes(),get_elapsed(),get_score());
    return 0;
}
