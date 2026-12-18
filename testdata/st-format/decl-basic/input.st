function_block  FB_A extends FB_B
 implements I_A,I_B
// header comment
{attribute 'hide'}
var_input constant // in
a:int;
bLong at %I* :bool:=true;   // c1
x1,x2 : ARRAY [0..9,1 .. 3] of  Real:=[3(0.0) ,2( 1.5)];// c2

 (* multi
   line *) p : pointer   to  string (80);
 Final:BOOL;
 st : ST_A:=(a:=1,
 b:=-2,
 c:=[1,
 2]);
 r : REFERENCE TO dint REF= x;


end_var
var
t:TIME:=T#1s;
end_var

