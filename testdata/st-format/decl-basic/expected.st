FUNCTION_BLOCK FB_A EXTENDS FB_B
    IMPLEMENTS I_A, I_B
// header comment
{attribute 'hide'}
VAR_INPUT CONSTANT // in
    a            : INT;
    bLong AT %I* : BOOL                      := TRUE;             // c1
    x1, x2       : ARRAY[0..9, 1..3] OF REAL := [3(0.0), 2(1.5)]; // c2

    (* multi
   line *) p : POINTER TO STRING(80);
    Final : BOOL;
    st : ST_A := (a := 1,
        b := -2,
        c := [1,
            2]);
    r : REFERENCE TO DINT REF= x;

END_VAR
VAR
    t : TIME := T#1s;
END_VAR
